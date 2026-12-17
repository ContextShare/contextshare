CREATE TABLE IF NOT EXISTS site_settings (
  id integer PRIMARY KEY CHECK (id=1),
  primary_color text NOT NULL CHECK (primary_color ~ '^#[A-Fa-f0-9]{6}$'),
  secondary_color text NOT NULL CHECK (secondary_color ~ '^#[A-Fa-f0-9]{6}$'),
  cutoff_seconds integer NOT NULL CHECK (cutoff_seconds BETWEEN 20 AND 300),
  refresh_seconds integer NOT NULL CHECK (refresh_seconds BETWEEN 2 AND 10),
  approvals_seconds integer NOT NULL CHECK (approvals_seconds BETWEEN 5 AND 120),
  bell_seconds integer NOT NULL CHECK (bell_seconds BETWEEN 15 AND 600),
  connections_seconds integer NOT NULL CHECK (connections_seconds BETWEEN 5 AND 120),
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO site_settings(id,primary_color,secondary_color,cutoff_seconds,refresh_seconds,approvals_seconds,bell_seconds,connections_seconds)
VALUES (1,'#0369a1','#7c3aed',30,5,8,60,15) ON CONFLICT DO NOTHING;
INSERT INTO schema_migrations(version,checksum) VALUES ('054_site_settings','site_settings_v1') ON CONFLICT DO NOTHING;
