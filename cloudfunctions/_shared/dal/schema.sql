-- Flora CloudBase PostgreSQL 私有 Schema 一次性迁移脚本（v1）
-- 严格对齐 cloudbase-arch-contract.md §1.3 & §4
-- 要求：
--   1. 所有业务表位于私有 schema `flora`，禁止 public schema 自动暴露；
--   2. 三个最小权限角色（flora_catalog_reader / flora_catalog_publisher / flora_user_app），无 BYPASSRLS；
--   3. 三张用户私有表启用 ENABLE + FORCE ROW LEVEL SECURITY，USING 与 WITH CHECK 同为
--      `_openid = nullif(current_setting('flora.owner', true), '')`，未设 owner 默认拒绝；
--   4. 服务端连接池每实例 max=2，事务内先 `SELECT set_config('flora.owner', $1, true)` 再执行参数化 SQL。

BEGIN;

CREATE SCHEMA IF NOT EXISTS flora;
REVOKE ALL ON SCHEMA flora FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA flora FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA flora FROM authenticated;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS flora.releases (
  version text PRIMARY KEY CHECK (version ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('staging', 'ready', 'committed', 'revoked')),
  manifest_key text NOT NULL CHECK (manifest_key ~ '^objects/[0-9a-f]{64}\.json$'),
  first_key text NOT NULL CHECK (first_key ~ '^objects/[0-9a-f]{64}\.json$'),
  pet_digest text NOT NULL CHECK (pet_digest ~ '^[0-9a-f]{64}$'),
  approval_digest text NOT NULL CHECK (approval_digest ~ '^[0-9a-f]{64}$'),
  species_n int NOT NULL CHECK (species_n >= 0),
  bouquet_n int NOT NULL CHECK (bouquet_n >= 0),
  min_schema int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Legacy releases remain readable, but cannot be sealed without a frozen plan.
ALTER TABLE flora.releases
  ADD COLUMN IF NOT EXISTS promotion jsonb,
  ADD COLUMN IF NOT EXISTS plan_digest text CHECK (plan_digest ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS object_digest text CHECK (object_digest ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS member_digest text CHECK (member_digest ~ '^[0-9a-f]{64}$');
CREATE INDEX IF NOT EXISTS release_gc ON flora.releases (state, created_at);

-- 发布端私有分页。清单页以内容摘要定位，验真页以计划摘要和页序号定位。
CREATE TABLE IF NOT EXISTS flora.publish_pages (
  page_key text PRIMARY KEY CHECK (page_key ~ '^(p[0-9a-f]{64}|j[0-9a-f]{64}:[0-9]{1,2})$'),
  payload jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS flora.catalog_head (
  slot text PRIMARY KEY CHECK (slot = 'live'),
  epoch bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  version text REFERENCES flora.releases (version),
  previous text REFERENCES flora.releases (version),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO flora.catalog_head (slot) VALUES ('live') ON CONFLICT (slot) DO NOTHING;

CREATE TABLE IF NOT EXISTS flora.bouquets (
  version text NOT NULL REFERENCES flora.releases (version),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  detail_key text NOT NULL CHECK (detail_key ~ '^objects/[0-9a-f]{64}\.json$'),
  material_type text NOT NULL CHECK (material_type IN ('fresh', 'dried-preserved')),
  pet_safe boolean NOT NULL CHECK (NOT pet_safe OR material_type = 'fresh'),
  PRIMARY KEY (version, id)
);

CREATE TABLE IF NOT EXISTS flora.species (
  version text NOT NULL REFERENCES flora.releases (version),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  detail_key text NOT NULL CHECK (detail_key ~ '^objects/[0-9a-f]{64}\.json$'),
  pet_safe boolean NOT NULL,
  PRIMARY KEY (version, id)
);

CREATE TABLE IF NOT EXISTS flora.user_profiles (
  _openid text PRIMARY KEY,
  profile_id text NOT NULL UNIQUE,
  profile jsonb,
  policy_version text,
  policy_agreed_at timestamptz,
  rev bigint NOT NULL DEFAULT 0 CHECK (rev >= 0),
  saved_total int NOT NULL DEFAULT 0 CHECK (saved_total BETWEEN 0 AND 200),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flora.saved_bouquets (
  _openid text NOT NULL REFERENCES flora.user_profiles (_openid) ON DELETE CASCADE,
  bouquet_id text NOT NULL CHECK (bouquet_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  saved_at timestamptz NOT NULL DEFAULT now(),
  recipe jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (_openid, bouquet_id)
);
CREATE INDEX IF NOT EXISTS saved_page ON flora.saved_bouquets (_openid, saved_at DESC, bouquet_id ASC);

CREATE TABLE IF NOT EXISTS flora.user_ops (
  _openid text NOT NULL REFERENCES flora.user_profiles (_openid) ON DELETE CASCADE,
  mutation_id uuid NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (_openid, mutation_id)
);
CREATE INDEX IF NOT EXISTS ops_gc ON flora.user_ops (expires_at);

CREATE TABLE IF NOT EXISTS flora.user_undos (
  _openid text NOT NULL REFERENCES flora.user_profiles (_openid) ON DELETE CASCADE,
  undo_id uuid NOT NULL,
  bouquet_id text NOT NULL CHECK (bouquet_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  snapshot jsonb NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (_openid, undo_id)
);
CREATE INDEX IF NOT EXISTS undos_gc ON flora.user_undos (expires_at);

CREATE TABLE IF NOT EXISTS flora.user_avatar_tickets (
  _openid text NOT NULL REFERENCES flora.user_profiles (_openid) ON DELETE CASCADE,
  ticket_id uuid NOT NULL,
  file_id text NOT NULL,
  staging_file_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'committed', 'revoked')),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (_openid, ticket_id)
);

ALTER TABLE flora.user_avatar_tickets ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS flora.rate_limits (
  _openid text NOT NULL,
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  hits int NOT NULL DEFAULT 0 CHECK (hits >= 0),
  PRIMARY KEY (_openid, bucket, window_start)
);

-- 同步升级已有安装的自动命名 CHECK 约束。
ALTER TABLE flora.rate_limits DROP CONSTRAINT IF EXISTS rate_limits_bucket_check;
ALTER TABLE flora.rate_limits ADD CONSTRAINT rate_limits_bucket_check
  CHECK (bucket IN ('read', 'write', 'avatar', 'feedback'));

CREATE TABLE IF NOT EXISTS flora.user_feedback (
  id text PRIMARY KEY,
  openid text NOT NULL,
  category text NOT NULL CHECK (category IN ('feature', 'flower', 'bug', 'other')),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 500),
  contact text NOT NULL DEFAULT '' CHECK (char_length(contact) <= 64),
  status text NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'archived')),
  dev_note text NOT NULL DEFAULT '' CHECK (char_length(dev_note) <= 200),
  client_meta jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(client_meta) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_feedback_status_created ON flora.user_feedback (status, created_at DESC);
CREATE INDEX IF NOT EXISTS user_feedback_owner_created ON flora.user_feedback (openid, created_at DESC);

-- 只读视图：flora-catalog 仅可查 committed 且未撤销的发行版
CREATE OR REPLACE VIEW flora.committed_releases AS
SELECT version, state, manifest_key, first_key, pet_digest, species_n, bouquet_n, min_schema, created_at, updated_at
FROM flora.releases
WHERE state = 'committed';

CREATE OR REPLACE VIEW flora.live_head AS
SELECT h.slot, h.epoch, h.version, h.previous, h.updated_at,
       r.manifest_key, r.first_key, r.min_schema
FROM flora.catalog_head h
LEFT JOIN flora.releases r ON r.version = h.version AND r.state = 'committed'
WHERE h.slot = 'live';

CREATE OR REPLACE VIEW flora.committed_bouquets AS
SELECT b.version, b.id, b.detail_key, b.material_type, b.pet_safe FROM flora.bouquets b JOIN flora.committed_releases r USING(version);
CREATE OR REPLACE VIEW flora.committed_species AS
SELECT s.version, s.id, s.detail_key, s.pet_safe FROM flora.species s JOIN flora.committed_releases r USING(version);
CREATE OR REPLACE VIEW flora.live_bouquets AS
SELECT b.id FROM flora.committed_bouquets b JOIN flora.live_head h USING(version);

CREATE OR REPLACE FUNCTION flora.protect_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'staging' OR NEW.plan_digest IS NULL OR NEW.object_digest IS NULL OR NEW.member_digest IS NULL THEN
      RAISE EXCEPTION 'missing plan';
    END IF;
  ELSIF OLD.state = 'staging' AND NEW.state = 'staging' AND OLD.plan_digest IS NOT NULL
        AND (to_jsonb(OLD) - 'promotion') = (to_jsonb(NEW) - 'promotion') THEN
    RETURN NEW;
  ELSIF NOT ((OLD.state = 'staging' AND NEW.state = 'ready' AND OLD.plan_digest IS NOT NULL)
          OR (OLD.state = 'ready' AND OLD.plan_digest IS NOT NULL AND NEW.state = 'committed')
          OR (OLD.state = 'committed' AND NEW.state = 'committed')
          OR NEW.state = 'revoked') THEN
    RAISE EXCEPTION 'invalid release transition';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION flora.protect_release() FROM PUBLIC;
DROP TRIGGER IF EXISTS protect_release ON flora.releases;
CREATE TRIGGER protect_release BEFORE INSERT OR UPDATE ON flora.releases
FOR EACH ROW EXECUTE FUNCTION flora.protect_release();

CREATE OR REPLACE FUNCTION flora.require_staging() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM flora.releases WHERE version = NEW.version AND state = 'staging' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'immutable release'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION flora.require_staging() FROM PUBLIC;
DROP TRIGGER IF EXISTS freeze_members ON flora.bouquets;
CREATE TRIGGER freeze_members BEFORE INSERT ON flora.bouquets FOR EACH ROW EXECUTE FUNCTION flora.require_staging();
DROP TRIGGER IF EXISTS freeze_members ON flora.species;
CREATE TRIGGER freeze_members BEFORE INSERT ON flora.species FOR EACH ROW EXECUTE FUNCTION flora.require_staging();

-- 撤销所有默认公共访问
REVOKE ALL ON ALL TABLES IN SCHEMA flora FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA flora FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA flora FROM authenticated;
  END IF;
END $$;

-- 创建 3 个最小权限受限应用角色（NOSUPERUSER, NOBYPASSRLS）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_catalog_reader') THEN
    CREATE ROLE flora_catalog_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_catalog_publisher') THEN
    CREATE ROLE flora_catalog_publisher NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_user_app') THEN
    CREATE ROLE flora_user_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA flora FROM flora_catalog_reader, flora_catalog_publisher, flora_user_app;
GRANT USAGE ON SCHEMA flora TO flora_catalog_reader, flora_catalog_publisher, flora_user_app;
GRANT SELECT ON flora.committed_releases, flora.live_head, flora.committed_bouquets, flora.committed_species TO flora_catalog_reader;
GRANT SELECT ON flora.live_head, flora.committed_bouquets, flora.committed_species, flora.catalog_head TO flora_catalog_publisher;
GRANT SELECT, INSERT ON flora.releases, flora.bouquets, flora.species TO flora_catalog_publisher;
GRANT SELECT, INSERT, UPDATE (payload) ON flora.publish_pages TO flora_catalog_publisher;
GRANT UPDATE (state, updated_at, promotion) ON flora.releases TO flora_catalog_publisher;
GRANT UPDATE (version, previous, epoch, updated_at) ON flora.catalog_head TO flora_catalog_publisher;
GRANT INSERT (id, openid, category, content, contact, client_meta, created_at, updated_at)
  ON flora.user_feedback TO flora_user_app;
GRANT SELECT, UPDATE (status, dev_note, updated_at) ON flora.user_feedback TO flora_catalog_publisher;
GRANT SELECT ON flora.live_bouquets TO flora_user_app;
GRANT SELECT, INSERT ON flora.user_profiles, flora.saved_bouquets, flora.user_ops,
  flora.user_undos, flora.user_avatar_tickets, flora.rate_limits TO flora_user_app;
GRANT UPDATE (profile, policy_version, policy_agreed_at, rev, saved_total, updated_at) ON flora.user_profiles TO flora_user_app;
GRANT UPDATE (recipe) ON flora.saved_bouquets TO flora_user_app;
GRANT UPDATE (request_hash, result, expires_at) ON flora.user_ops TO flora_user_app;
GRANT UPDATE (consumed) ON flora.user_undos TO flora_user_app;
GRANT UPDATE (file_id, metadata, status) ON flora.user_avatar_tickets TO flora_user_app;
GRANT UPDATE (hits) ON flora.rate_limits TO flora_user_app;
GRANT DELETE ON flora.saved_bouquets, flora.user_undos TO flora_user_app;

-- 强制行级安全（ENABLE + FORCE ROW LEVEL SECURITY）
ALTER TABLE flora.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.user_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_user_profiles_owner ON flora.user_profiles;
CREATE POLICY flora_user_profiles_owner ON flora.user_profiles
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

ALTER TABLE flora.saved_bouquets ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.saved_bouquets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_saved_bouquets_owner ON flora.saved_bouquets;
CREATE POLICY flora_saved_bouquets_owner ON flora.saved_bouquets
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

ALTER TABLE flora.user_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.user_ops FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_user_ops_owner ON flora.user_ops;
CREATE POLICY flora_user_ops_owner ON flora.user_ops
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

ALTER TABLE flora.user_undos ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.user_undos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_user_undos_owner ON flora.user_undos;
CREATE POLICY flora_user_undos_owner ON flora.user_undos
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

ALTER TABLE flora.user_avatar_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.user_avatar_tickets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_user_avatar_tickets_owner ON flora.user_avatar_tickets;
CREATE POLICY flora_user_avatar_tickets_owner ON flora.user_avatar_tickets
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

ALTER TABLE flora.user_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.user_feedback FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_feedback_submit ON flora.user_feedback;
CREATE POLICY flora_feedback_submit ON flora.user_feedback FOR INSERT TO flora_user_app
  WITH CHECK (openid = nullif(current_setting('flora.owner', true), '') AND status = 'unread' AND dev_note = '');
DROP POLICY IF EXISTS flora_feedback_list ON flora.user_feedback;
CREATE POLICY flora_feedback_list ON flora.user_feedback FOR SELECT TO flora_catalog_publisher USING (true);
DROP POLICY IF EXISTS flora_feedback_update ON flora.user_feedback;
CREATE POLICY flora_feedback_update ON flora.user_feedback FOR UPDATE TO flora_catalog_publisher
  USING (true) WITH CHECK (true);

ALTER TABLE flora.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE flora.rate_limits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flora_rate_limits_owner ON flora.rate_limits;
CREATE POLICY flora_rate_limits_owner ON flora.rate_limits
  FOR ALL TO flora_user_app
  USING (_openid = nullif(current_setting('flora.owner', true), ''))
  WITH CHECK (_openid = nullif(current_setting('flora.owner', true), ''));

COMMIT;
