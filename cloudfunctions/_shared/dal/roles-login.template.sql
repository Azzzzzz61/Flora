-- Flora CloudBase PostgreSQL 最小权限 LOGIN 角色模板（零密码模板）
--
-- 使用说明：
--   1. 先执行同目录 schema.sql 初始化私有 schema `flora`、表、视图、RLS 与 3 个 NOLOGIN 权限组角色；
--   2. 在 CloudBase 控制台 PostgreSQL SQL 编辑器中，将下方 3 处 <REPLACE_WITH_STRONG_PASSWORD_*>
--      替换为至少 32 位高熵随机口令后执行（严禁把真实口令写入仓库或文档）；
--   3. 分别将 3 个 LOGIN 账号凭据配置到对应云函数的环境变量（互不复用）：
--      - flora-catalog         -> flora_reader_login    (仅拥有 flora_catalog_reader 只读权)
--      - flora-catalog-publish -> flora_publisher_login (仅拥有 flora_catalog_publisher 发布权，零私表权)
--      - flora-user            -> flora_user_login      (仅拥有 flora_user_app 权，受 FORCE RLS 约束)
--   4. 所有 LOGIN 角色均为 NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS，并回收 public schema 默认权限。

BEGIN;

-- 收回 public schema 默认建表与匿名访问权限，防止意外暴露
-- 共享库先核对其他角色对 public 的依赖，必要时预先显式回授。历史同名角色需核对
-- pg_roles、pg_auth_members、对象所有权和既有 ACL，禁止超权、跨角色继承或 BYPASSRLS。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN
    ('flora_reader_login','flora_publisher_login','flora_user_login','flora_catalog_reader','flora_catalog_publisher','flora_user_app')
    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'unsafe existing Flora role';
  END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE USAGE ON SCHEMA public FROM PUBLIC;

-- 1) 公开只读目录登录账号（供 flora-catalog 使用）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_reader_login') THEN
    CREATE ROLE flora_reader_login
      LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
      PASSWORD '<REPLACE_WITH_STRONG_PASSWORD_READER>';
  END IF;
END $$;
GRANT flora_catalog_reader TO flora_reader_login;
REVOKE ALL ON SCHEMA public FROM flora_reader_login;
ALTER ROLE flora_reader_login SET search_path = flora;
ALTER ROLE flora_reader_login SET statement_timeout = '15s';

-- 2) 受控发布管理登录账号（供 flora-catalog-publish 使用）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_publisher_login') THEN
    CREATE ROLE flora_publisher_login
      LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
      PASSWORD '<REPLACE_WITH_STRONG_PASSWORD_PUBLISHER>';
  END IF;
END $$;
GRANT flora_catalog_publisher TO flora_publisher_login;
REVOKE ALL ON SCHEMA public FROM flora_publisher_login;
ALTER ROLE flora_publisher_login SET search_path = flora;
ALTER ROLE flora_publisher_login SET statement_timeout = '30s';

-- 3) 私有用户读写登录账号（供 flora-user 使用，所有私表受 FORCE RLS 强制隔离）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flora_user_login') THEN
    CREATE ROLE flora_user_login
      LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
      PASSWORD '<REPLACE_WITH_STRONG_PASSWORD_USER>';
  END IF;
END $$;
GRANT flora_user_app TO flora_user_login;
REVOKE ALL ON SCHEMA public FROM flora_user_login;
ALTER ROLE flora_user_login SET search_path = flora;
ALTER ROLE flora_user_login SET statement_timeout = '15s';

COMMIT;
