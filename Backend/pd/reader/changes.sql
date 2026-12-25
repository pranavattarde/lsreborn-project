CREATE TABLE IF NOT EXISTS lsr_pd_web_changes (
  operation_id CHAR(24) NOT NULL PRIMARY KEY,
  signature CHAR(64) NOT NULL,
  actor VARCHAR(20) NOT NULL,
  operation_kind VARCHAR(20) NOT NULL,
  position_id INT UNSIGNED NOT NULL,
  badge INT UNSIGNED NULL,
  reason VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX lsr_pd_badge (badge)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
