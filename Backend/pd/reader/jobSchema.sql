-- MariaDB. Run each block as a single statement, without enabling multi-statements.
-- The installer uses a locked, local definer with limited column grants.
CREATE TABLE IF NOT EXISTS lsr_pd_job_links (
 citizenid VARCHAR(50) COLLATE utf8mb4_bin PRIMARY KEY,
 callsign VARCHAR(18) UNIQUE,
 badge INT UNSIGNED NOT NULL UNIQUE,
 grade INT NULL,
 previous_grade INT NULL,
 previous_callsign VARCHAR(18) NULL,
 revision INT UNSIGNED NOT NULL DEFAULT 1,
 web_version INT UNSIGNED NOT NULL DEFAULT 0,
 applied_version INT UNSIGNED NOT NULL DEFAULT 0,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
-- next
CREATE OR REPLACE DEFINER='lsr_pd_jobs'@'localhost' SQL SECURITY DEFINER VIEW lsr_pd_job_source AS
 SELECT p.citizenid AS cid,JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.callsign')) AS player_sign,
 JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.lsrPdBadge')) AS player_badge,
 (SELECT COUNT(*) FROM save_jobs s WHERE BINARY s.cid=BINARY p.citizenid AND s.job='police') AS saved_count,
 (SELECT MAX(s.grade) FROM save_jobs s WHERE BINARY s.cid=BINARY p.citizenid AND s.job='police') AS saved_grade
 FROM players p
-- next
CREATE OR REPLACE DEFINER='lsr_pd_jobs'@'localhost' PROCEDURE lsr_pd_set_job(
 IN who VARCHAR(50), IN expected_grade INT, IN expected_sign VARCHAR(18),
 IN wanted_grade INT, IN wanted_sign VARCHAR(18), IN permanent_badge INT)
 SQL SECURITY DEFINER MODIFIES SQL DATA
BEGIN
 DECLARE old_job VARCHAR(60);
 DECLARE old_grade INT;
 DECLARE old_sign VARCHAR(60);
 DECLARE old_badge VARCHAR(60);
 DECLARE grade_name VARCHAR(50);
 DECLARE salary INT;
 DECLARE saved INT;
 DECLARE saved_level INT;
 DECLARE new_job TEXT;
 IF who IS NULL OR permanent_badge IS NULL OR permanent_badge NOT BETWEEN 1 AND 99999999
    OR (wanted_grade IS NULL AND expected_grade IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid PD change';
 END IF;
 SELECT JSON_UNQUOTE(JSON_EXTRACT(job,'$.name')), JSON_UNQUOTE(JSON_EXTRACT(job,'$.grade.level')),
 JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.callsign')),JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.lsrPdBadge'))
 INTO old_job,old_grade,old_sign,old_badge FROM players WHERE BINARY citizenid=BINARY who FOR UPDATE;
 SELECT COUNT(*),MAX(grade) INTO saved,saved_level FROM save_jobs WHERE BINARY cid=BINARY who AND job='police' FOR UPDATE;
 IF old_job IS NULL OR NOT (old_sign <=> expected_sign)
    OR (old_badge IS NOT NULL AND old_badge NOT IN ('','null',CAST(permanent_badge AS CHAR)))
    OR (expected_grade IS NULL AND (old_job<>'unemployed' OR saved<>0))
    OR (expected_grade IS NOT NULL AND (old_job<>'police' OR NOT (old_grade <=> expected_grade)
       OR saved<>1 OR NOT (saved_level <=> expected_grade))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Job changed';
 END IF;
 IF wanted_grade IS NULL THEN
    SET new_job=JSON_OBJECT('name','unemployed','type','none','label','Civilian','isboss',JSON_EXTRACT('false','$'),
      'payment',10,'onduty',JSON_EXTRACT('true','$'),'grade',JSON_OBJECT('name','Freelancer','level',0));
    DELETE FROM save_jobs WHERE BINARY cid=BINARY who AND job='police' AND grade=expected_grade;
 ELSE
    SET grade_name=CASE wanted_grade WHEN 2 THEN 'Officer' WHEN 4 THEN 'Senior Officer' WHEN 6 THEN 'Corporal'
        WHEN 7 THEN 'Sergeant' WHEN 8 THEN 'Head Sergeant' WHEN 12 THEN 'Lieutenant' WHEN 13 THEN 'Captain'
        WHEN 18 THEN 'Assistant Chief' WHEN 20 THEN 'Chief' END;
    SET salary=CASE wanted_grade WHEN 2 THEN 500 WHEN 4 THEN 550 WHEN 6 THEN 600 WHEN 7 THEN 650
        WHEN 8 THEN 700 WHEN 12 THEN 750 WHEN 13 THEN 800 WHEN 18 THEN 950 WHEN 20 THEN 1000 END;
    IF grade_name IS NULL OR wanted_sign IS NULL OR wanted_sign NOT REGEXP '^2[0-9]{2}$'
        OR wanted_grade <> CASE WHEN wanted_sign='200' THEN 20 WHEN wanted_sign='201' THEN 18
            WHEN wanted_sign BETWEEN '210' AND '211' THEN 13 WHEN wanted_sign BETWEEN '220' AND '221' THEN 12
            WHEN wanted_sign BETWEEN '230' AND '233' THEN 8 WHEN wanted_sign BETWEEN '240' AND '245' THEN 7
            WHEN wanted_sign BETWEEN '250' AND '257' THEN 6 WHEN wanted_sign BETWEEN '260' AND '269' THEN 4
            WHEN wanted_sign BETWEEN '270' AND '279' THEN 2 ELSE -1 END THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Grade unavailable';
    END IF;
    SET new_job=JSON_OBJECT('name','police','type','leo','label','Law Enforcement',
       'isboss',JSON_EXTRACT(IF(wanted_grade>=12,'true','false'),'$'),'payment',CAST(salary AS SIGNED),
       'onduty',JSON_EXTRACT('false','$'),'grade',JSON_OBJECT('name',grade_name,'level',CAST(wanted_grade AS SIGNED)));
    IF saved=0 THEN
      INSERT INTO save_jobs (cid,job,grade) VALUES (who,'police',wanted_grade);
    ELSE
      UPDATE save_jobs SET grade=wanted_grade WHERE BINARY cid=BINARY who AND job='police' AND grade=expected_grade;
    END IF;
 END IF;
 UPDATE players SET job=new_job,metadata=JSON_SET(metadata,'$.callsign',COALESCE(wanted_sign,'NO CALLSIGN'),
   '$.lsrPdBadge',CAST(permanent_badge AS SIGNED)) WHERE BINARY citizenid=BINARY who;
END
