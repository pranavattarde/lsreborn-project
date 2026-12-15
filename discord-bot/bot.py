"""Optional single-worker Discord role synchronizer. Configuration is environment-only."""

import asyncio
from contextlib import contextmanager
import logging
import os
from pathlib import Path, PurePosixPath
import ssl
from tempfile import TemporaryDirectory

import discord
from discord.ext import tasks
import pymysql

log = logging.getLogger("app-bot")
intents = discord.Intents.default()
intents.members = True
bot = discord.Client(intents=intents, allowed_mentions=discord.AllowedMentions.none())


def required(name, fallback=None):
    value = os.getenv(name) or (os.getenv(fallback) if fallback else None)
    if not value or not value.strip():
        raise RuntimeError(f"Set {name} before starting the Discord service.")
    return value.strip()


def database_engine():
    engine = os.getenv("DB_ENGINE", "mysql").strip().lower()
    if engine in {"postgres", "postgresql"}:
        return "postgres"
    if engine == "mysql":
        return engine
    raise RuntimeError("DB_ENGINE must be mysql or postgres.")


def mysql_socket():
    value = os.getenv("DB_SOCKET_PATH", "").strip()
    if not value:
        return None
    host = os.getenv("DB_HOST", "").strip()
    path = PurePosixPath(value)
    if (database_engine() != "mysql" or os.name != "posix"
            or host not in {"", "localhost", "127.0.0.1", "::1"}
            or not path.is_absolute() or value.startswith("//")
            or "\\" in value or ".." in path.parts or "\0" in value):
        raise RuntimeError("DB_SOCKET_PATH requires a local MySQL server and an absolute Unix socket path.")
    return value


@contextmanager
def postgres_ca(ca, path):
    # libpq reads certificates from a file during the TLS handshake.
    if ca:
        with TemporaryDirectory(prefix="lsr-bot-ca-") as directory:
            pem = Path(directory) / "ca.pem"
            pem.write_bytes(ca.encode("ascii"))
            yield str(pem)
    else:
        yield str(path)


def db_connect():
    postgres = database_engine() == "postgres"
    socket_path = mysql_socket()
    ca = os.getenv("DB_SSL_CA", "").replace("\\n", "\n")
    path = os.getenv("DB_SSL_CA_PATH") or Path(__file__).resolve().parents[1] / "Backend" / "ca.pem"
    config = dict(
        user=required("DB_USER"), password=required("DB_PASSWORD"),
        connect_timeout=5, autocommit=True,
    )
    if socket_path:
        config["unix_socket"] = socket_path
    else:
        config.update(host=required("DB_HOST"), port=int(os.getenv("DB_PORT") or (5432 if postgres else 3306)))
    if postgres:
        import psycopg
        from psycopg.rows import dict_row
        with postgres_ca(ca, path) as root:
            return psycopg.connect(
                **config, dbname=required("DB_NAME"), row_factory=dict_row,
                sslmode="verify-full", sslrootcert=root,
                options="-c timezone=UTC -c statement_timeout=8000",
            )

    context = None if socket_path else ssl.create_default_context(
        cadata=ca or None,
        cafile=None if ca else str(path),
    )
    return pymysql.connect(
        **config, database=required("DB_NAME"), ssl=context,
        read_timeout=8, write_timeout=8, cursorclass=pymysql.cursors.DictCursor,
        init_command="SET time_zone = '+00:00'",
    )


def _query(sql, args):
    # No database socket is held while waiting on Discord.
    with db_connect() as connection, connection.cursor() as cursor:
        cursor.execute(sql, args)
        # psycopg.execute returns the cursor, while pymysql.execute returns a count.
        return cursor.fetchall() if cursor.description else cursor.rowcount


async def query(sql, *args):
    return await asyncio.to_thread(_query, sql, args)


async def save_applicant(discord_id, username, original):
    insert = ("INSERT INTO discord_users (discord_id, username, original_applicant_role_id) "
              "VALUES (%s, %s, %s) ")
    if database_engine() == "postgres":
        await query(
            insert + "ON CONFLICT (discord_id) DO UPDATE SET username=EXCLUDED.username, "
            "original_applicant_role_id=COALESCE(EXCLUDED.original_applicant_role_id, "
            "discord_users.original_applicant_role_id)",
            discord_id, username, original,
        )
    else:
        await query(
            insert + "ON DUPLICATE KEY UPDATE username=%s, "
            "original_applicant_role_id=COALESCE(%s, original_applicant_role_id)",
            discord_id, username, original, username, original,
        )


async def save_cooldown(discord_id, username):
    insert = "INSERT INTO discord_users (discord_id, username, cooldown_expiry) "
    if database_engine() == "postgres":
        sql = (insert + "VALUES (%s, %s, CURRENT_TIMESTAMP + INTERVAL '24 hours') "
               "ON CONFLICT (discord_id) DO UPDATE SET cooldown_expiry="
               "COALESCE(discord_users.cooldown_expiry, EXCLUDED.cooldown_expiry)")
    else:
        sql = (insert + "VALUES (%s, %s, UTC_TIMESTAMP() + INTERVAL 24 HOUR) ON DUPLICATE KEY UPDATE "
               "cooldown_expiry=COALESCE(cooldown_expiry, UTC_TIMESTAMP() + INTERVAL 24 HOUR)")
    await query(sql, discord_id, username)


async def resolve_member(guild, discord_id):
    member = guild.get_member(int(discord_id))
    if member is None:
        try:
            member = await guild.fetch_member(int(discord_id))
        except discord.NotFound:
            return None
    return member


def role(guild, env_name):
    result = guild.get_role(int(required(env_name)))
    if result is None:
        raise RuntimeError(f"{env_name} does not exist in the configured guild.")
    return result


async def process_application(guild, row):
    discord_id = str(row["discordId"])
    member = await resolve_member(guild, discord_id)
    if not member:
        return
    status = row["status"]
    waiting = role(guild, "WAITING_FOR_APPROVAL_ROLE_ID")
    if status == "pending":
        applicant = role(guild, "APPLICATION_ROLE_ID")
        premium = role(guild, "PREMIUM_APPLICANT_ROLE_ID")
        original = next((str(r.id) for r in (premium, applicant) if r in member.roles), None)
        await save_applicant(discord_id, member.name, original)
        await member.add_roles(waiting, reason="Application submitted")
        await member.remove_roles(applicant, premium, reason="Application submitted")
    else:
        # The API normally completes decisions with notified=1. Only pending
        # delivery rows are eligible here, including legacy decisions.
        channel = guild.get_channel(int(required("TARGET_CHANNEL_ID")))
        if channel is None:
            raise RuntimeError("Decision channel unavailable")
        if status == "approved":
            await member.add_roles(role(guild, "WHITELISTED_ROLE_ID"), reason="Application approved")
        else:
            await save_cooldown(discord_id, member.name)
            await member.add_roles(role(guild, "COOLDOWN_ROLE_ID"), reason="Application rejected")
        await member.remove_roles(waiting, reason="Application reviewed")
        await channel.send(embed=discord.Embed(
            title=f"Application {status}",
            description=f"{member.mention}, your LSReborn application has been {status}.",
            color=0x00AA66 if status == "approved" else 0xAA3333,
        ))
    changed = await query(
        "UPDATE applications SET notified=1 WHERE id=%s AND status=%s AND notified=0", row["id"], status
    )
    if not changed and status == "pending":
        # A staff decision won the race. Never mark that decision as delivered.
        await member.remove_roles(waiting, reason="Application already reviewed")


async def process_cooldown(guild, row):
    discord_id = str(row["discord_id"])
    member = await resolve_member(guild, discord_id)
    if not member:
        return
    # Only restore known application roles. Legacy rows may contain the string "None".
    original = str(row["original_applicant_role_id"])
    allowed = {required("APPLICATION_ROLE_ID"), required("PREMIUM_APPLICANT_ROLE_ID")}
    if original in allowed and role(guild, "WHITELISTED_ROLE_ID") not in member.roles:
        restore = guild.get_role(int(original))
        if restore is None:
            raise RuntimeError("Applicant role no longer exists")
        await member.add_roles(restore, reason="Cooldown expired")
    await member.remove_roles(role(guild, "COOLDOWN_ROLE_ID"), reason="Cooldown expired")
    await query("UPDATE discord_users SET cooldown_expiry=NULL, original_applicant_role_id=NULL "
                "WHERE discord_id=%s AND cooldown_expiry=%s", discord_id, row["cooldown_expiry"])


async def process_rows(sql, handler):
    guild = bot.get_guild(int(required("ACTIVE_GUILD_ID", "GUILD_ID")))
    if not guild:
        return
    for row in await query(sql):
        try:
            await handler(guild, row)
        except Exception as error:
            log.warning("Role sync deferred (%s)", type(error).__name__)


@tasks.loop(seconds=15)
async def check_applications():
    try:
        discord_column = 'discordid AS "discordId"' if database_engine() == "postgres" else "discordId"
        await process_rows(
            f"SELECT id, {discord_column}, status FROM applications WHERE notified=0 "
            "AND status IN ('pending','approved','rejected') ORDER BY id", process_application,
        )
    except Exception as error:
        log.warning("Application sync unavailable (%s), retrying", type(error).__name__)


@tasks.loop(minutes=5)
async def check_cooldowns():
    try:
        await process_rows(
            "SELECT discord_id, original_applicant_role_id, cooldown_expiry FROM discord_users "
            "WHERE cooldown_expiry < CURRENT_TIMESTAMP", process_cooldown,
        )
    except Exception as error:
        log.warning("Cooldown sync unavailable (%s), retrying", type(error).__name__)


@bot.event
async def on_ready():
    for worker in (check_applications, check_cooldowns):
        if not worker.is_running():
            worker.start()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    database_engine()
    if not mysql_socket():
        required("DB_HOST")
    for key in ("DB_USER", "DB_PASSWORD", "DB_NAME"):
        required(key)
    for key in ("TARGET_CHANNEL_ID", "APPLICATION_ROLE_ID", "PREMIUM_APPLICANT_ROLE_ID",
                "WAITING_FOR_APPROVAL_ROLE_ID", "WHITELISTED_ROLE_ID", "COOLDOWN_ROLE_ID"):
        int(required(key))
    int(required("ACTIVE_GUILD_ID", "GUILD_ID"))
    bot.run(required("ACTIVE_BOT_TOKEN", "DISCORD_BOT_TOKEN"))
