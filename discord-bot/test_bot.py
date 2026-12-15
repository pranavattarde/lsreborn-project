"""Offline role transition tests. Run with python -B -m unittest discover -s discord-bot."""

import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, Mock, patch

import bot


class DatabaseConnections(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {
            "DB_HOST": "db.example.test", "DB_USER": "app", "DB_PASSWORD": "fixture",
            "DB_NAME": "roleplay",
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.pg = SimpleNamespace(connect=Mock())
        self.rows = SimpleNamespace(dict_row=object())
        drivers = patch.dict(sys.modules, {"psycopg": self.pg, "psycopg.rows": self.rows})
        drivers.start()
        self.addCleanup(drivers.stop)
        mysql = patch.object(bot.pymysql, "connect")
        self.mysql = mysql.start()
        self.addCleanup(mysql.stop)

    def test_mysql_is_default_and_verifies_ca_in_utc(self):
        os.environ["DB_SSL_CA"] = "first\\nsecond"
        with patch.object(bot.ssl, "create_default_context") as context:
            bot.db_connect()
        context.assert_called_once_with(cadata="first\nsecond", cafile=None)
        config = self.mysql.call_args.kwargs
        self.assertEqual(config["port"], 3306)
        self.assertEqual(config["database"], "roleplay")
        self.assertIs(config["ssl"], context.return_value)
        self.assertEqual(config["init_command"], "SET time_zone = '+00:00'")
        self.assertIs(config["cursorclass"], bot.pymysql.cursors.DictCursor)
        self.pg.connect.assert_not_called()

    def test_unix_socket_skips_tls_and_does_not_fall_back_to_tcp(self):
        os.environ.update(DB_HOST="localhost", DB_SOCKET_PATH="/run/mysqld/mysqld.sock",
                          DB_SSL_CA_PATH="missing.pem", NODE_ENV="production")
        self.mysql.side_effect = OSError("socket unavailable")
        with patch.object(bot.os, "name", "posix"), patch.object(bot.ssl, "create_default_context") as context:
            with self.assertRaisesRegex(OSError, "socket unavailable"):
                bot.db_connect()
        self.mysql.assert_called_once()
        config = self.mysql.call_args.kwargs
        self.assertEqual(config["unix_socket"], "/run/mysqld/mysqld.sock")
        self.assertNotIn("host", config)
        self.assertNotIn("port", config)
        self.assertIsNone(config["ssl"])
        context.assert_not_called()
        self.pg.connect.assert_not_called()

    def test_invalid_or_remote_socket_settings_are_rejected_before_connecting(self):
        for engine, host, path in [
            ("mysql", "db.example.test", "/run/mysql.sock"),
            ("postgres", "localhost", "/run/mysql.sock"),
            ("mysql", "localhost", "relative.sock"),
            ("mysql", "localhost", "//remote/share.sock"),
            ("mysql", "localhost", "/run/../mysql.sock"),
        ]:
            with self.subTest(engine=engine, host=host, path=path), patch.object(bot.os, "name", "posix"):
                os.environ.update(DB_ENGINE=engine, DB_HOST=host, DB_SOCKET_PATH=path)
                with self.assertRaisesRegex(RuntimeError, "DB_SOCKET_PATH"):
                    bot.db_connect()
        self.mysql.assert_not_called()
        self.pg.connect.assert_not_called()

    def test_postgres_verifies_hostname_and_certificate_with_dictionary_rows(self):
        os.environ.update(DB_ENGINE="postgres", DB_PORT="15432", DB_SSL_CA_PATH="trusted.pem")
        bot.db_connect()
        config = self.pg.connect.call_args.kwargs
        self.assertEqual(config["host"], "db.example.test")
        self.assertEqual(config["port"], 15432)
        self.assertEqual(config["dbname"], "roleplay")
        self.assertEqual(config["sslmode"], "verify-full")
        self.assertEqual(config["sslrootcert"], "trusted.pem")
        self.assertIn("timezone=UTC", config["options"])
        self.assertTrue(config["autocommit"])
        self.assertIs(config["row_factory"], self.rows.dict_row)
        self.mysql.assert_not_called()

    def test_postgres_inline_ca_file_removed_after_failed_handshake(self):
        os.environ.update(DB_ENGINE="postgres", DB_SSL_CA="first\\nsecond")

        def connect(**config):
            self.assertEqual(config["port"], 5432)
            self.assertEqual(Path(config["sslrootcert"]).read_bytes(), b"first\nsecond")
            raise ConnectionError("offline")

        self.pg.connect.side_effect = connect
        with self.assertRaises(ConnectionError):
            bot.db_connect()
        self.assertFalse(Path(self.pg.connect.call_args.kwargs["sslrootcert"]).exists())

    def test_same_aiven_project_ca_used_by_default(self):
        expected = str(Path(bot.__file__).resolve().parents[1] / "Backend" / "ca.pem")
        with patch.object(bot.ssl, "create_default_context") as context:
            bot.db_connect()
            context.assert_called_once_with(cadata=None, cafile=expected)
        os.environ["DB_ENGINE"] = "postgres"
        bot.db_connect()
        self.assertEqual(self.pg.connect.call_args.kwargs["sslrootcert"], expected)

    def test_unknown_engine_rejected_before_connecting(self):
        os.environ["DB_ENGINE"] = "unknown"
        with self.assertRaisesRegex(RuntimeError, "DB_ENGINE"):
            bot.db_connect()
        self.mysql.assert_not_called()
        self.pg.connect.assert_not_called()

    def test_both_engines_preserve_zero_affected_rows_and_fetch_results(self):
        for engine, connect in (("mysql", self.mysql), ("postgres", self.pg.connect)):
            with self.subTest(engine=engine), patch.object(bot.ssl, "create_default_context"):
                os.environ.update(DB_ENGINE=engine, DB_SSL_CA_PATH="trusted.pem")
                db = connect.return_value = MagicMock()
                cursor = db.__enter__.return_value.cursor.return_value.__enter__.return_value
                cursor.execute.return_value = cursor if engine == "postgres" else 0
                cursor.description, cursor.rowcount = None, 0
                self.assertEqual(bot._query("UPDATE applications SET notified=1 WHERE id=%s", (5,)), 0)
                cursor.description = ("id",)
                cursor.fetchall.return_value = [{"id": 5}]
                self.assertEqual(bot._query("SELECT id FROM applications", ()), [{"id": 5}])
                self.assertEqual(db.__exit__.call_count, 2)


class RoleTransitions(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        env = patch.dict(os.environ, {
            "APPLICATION_ROLE_ID": "11", "PREMIUM_APPLICANT_ROLE_ID": "12",
            "WAITING_FOR_APPROVAL_ROLE_ID": "13", "WHITELISTED_ROLE_ID": "14",
            "COOLDOWN_ROLE_ID": "15", "TARGET_CHANNEL_ID": "16",
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.roles = {i: SimpleNamespace(id=i) for i in range(11, 18)}
        self.member = SimpleNamespace(name="Player", mention="Player", roles=[self.roles[12]],
                                      add_roles=AsyncMock(), remove_roles=AsyncMock())
        self.channel = SimpleNamespace(send=AsyncMock())
        self.guild = SimpleNamespace(get_role=self.roles.get, get_member=lambda _: self.member,
                                     get_channel=lambda _: self.channel)
        db = patch.object(bot, "query", new_callable=AsyncMock)
        self.query = db.start()
        self.addCleanup(db.stop)

    async def test_pending_saves_premium_and_guards_against_intervening_decision(self):
        self.query.side_effect = [1, 0]
        await bot.process_application(self.guild, {"id": 4, "discordId": "99", "status": "pending"})
        self.assertEqual(self.query.await_args_list[0].args[-1], "12")
        self.assertIn("AND status=%s AND notified=0", self.query.await_args.args[0])
        self.member.add_roles.assert_awaited_once_with(self.roles[13], reason="Application submitted")
        self.assertEqual(self.member.remove_roles.await_args.args, (self.roles[13],))
        self.channel.send.assert_not_awaited()

    async def test_missing_approval_grant_is_retried_and_recorded(self):
        self.query.return_value = 1
        await bot.process_application(self.guild, {"id": 4, "discordId": "99", "status": "approved"})
        self.member.add_roles.assert_awaited_once_with(self.roles[14], reason="Application approved")
        self.member.remove_roles.assert_awaited_once_with(self.roles[13], reason="Application reviewed")
        self.channel.send.assert_awaited_once()
        self.assertEqual(self.query.await_args.args[1:], (4, "approved"))

    async def test_pending_and_rejected_use_the_selected_upsert_dialect(self):
        for engine in ("mysql", "postgres"):
            with self.subTest(engine=engine):
                os.environ["DB_ENGINE"] = engine
                self.query.reset_mock()
                await bot.save_applicant("99", "Player", "12")
                await bot.process_application(self.guild, {"id": 4, "discordId": "99", "status": "rejected"})
                pending, rejected, update = self.query.await_args_list
                syntax = "ON CONFLICT (discord_id)" if engine == "postgres" else "ON DUPLICATE KEY"
                for call in (pending, rejected):
                    self.assertIn(syntax, call.args[0])
                    self.assertIn("COALESCE", call.args[0])
                    self.assertEqual(call.args[0].count("%s"), len(call.args) - 1)
                    self.assertEqual(call.args[1:3], ("99", "Player"))
                self.assertIn("INTERVAL '24 hours'" if engine == "postgres" else "INTERVAL 24 HOUR",
                              rejected.args[0])
                self.assertEqual(update.args[1:], (4, "rejected"))

    async def test_pollers_return_the_same_keys_for_both_databases(self):
        for engine in ("mysql", "postgres"):
            with self.subTest(engine=engine), patch.object(bot, "process_rows", new_callable=AsyncMock) as rows:
                os.environ["DB_ENGINE"] = engine
                await bot.check_applications.coro()
                await bot.check_cooldowns.coro()
                applications, cooldowns = rows.await_args_list
                column = 'discordid AS "discordId"' if engine == "postgres" else "discordId"
                self.assertIn(column, applications.args[0])
                self.assertIn("cooldown_expiry < CURRENT_TIMESTAMP", cooldowns.args[0])

    async def test_cooldown_skips_legacy_or_unrelated_role_ids(self):
        for original in ("None", None, "17"):
            await bot.process_cooldown(self.guild, {
                "discord_id": "99", "original_applicant_role_id": original, "cooldown_expiry": "fixture",
            })
        self.member.add_roles.assert_not_awaited()
        self.assertEqual(self.member.remove_roles.await_count, 3)
        self.assertEqual(self.query.await_count, 3)

    async def test_discord_reconnect_does_not_duplicate_workers(self):
        running = Mock(is_running=Mock(return_value=True))
        idle = Mock(is_running=Mock(return_value=False))
        with patch.object(bot, "check_applications", running), patch.object(bot, "check_cooldowns", idle):
            await bot.on_ready()
        running.start.assert_not_called()
        idle.start.assert_called_once()

    async def test_credentials_are_mandatory(self):
        with self.assertRaisesRegex(RuntimeError, "DB_PASSWORD"):
            bot.required("DB_PASSWORD")
