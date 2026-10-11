// Test environment: a separate database (walashy_test), separate media folder, local AI, sandbox payments.
const host = process.env.TEST_DB_HOST ?? "127.0.0.1:5433";
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? `postgres://walashy_app:walashy_dev_app@${host}/walashy_test`;
process.env.MIGRATION_DATABASE_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? `postgres://walashy:walashy_dev_owner@${host}/walashy_test`;
process.env.MEDIA_DIR = "./.test-media";
process.env.AI_PROVIDER ??= "local";
process.env.SERVE_WEB = "false";
process.env.CHECKOUT_RESERVATION_MINUTES = "15";
process.env.ADMIN_PHONE = "+15550009999";
process.env.LOG_LEVEL = "silent";
process.env.EMAIL_PROVIDER = "log"; // never send real e-mail from tests
process.env.ADMIN_EMAIL = "Admin.Bootstrap@Example.com";
