import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { allowedOrigins, config, isDev } from "./config.js";
import { pool } from "./lib/db.js";
import { AppError } from "./lib/errors.js";
import { translateError } from "./lib/i18n.js";
import { loggerOptions } from "./lib/logger.js";
import { SESSION_COOKIE, loadSession } from "./lib/sessions.js";
import { localeOf } from "./http.js";
import { adminRoutes, health } from "./modules/admin.js";
import { adminInsightRoutes } from "./modules/admin-insights.js";
import { adminCatalogRoutes } from "./modules/admin-catalog.js";
import { supportRoutes } from "./modules/support.js";
import { renderPage, seoRoutes } from "./modules/seo.js";
import { privacyRoutes } from "./modules/privacy.js";
import { bannerRoutes } from "./modules/banners.js";
import { authRoutes } from "./modules/auth.js";
import { profileRoutes } from "./modules/profile.js";
import { catalogRoutes } from "./modules/catalog.js";
import { listingRoutes } from "./modules/listings.js";
import { marketRoutes } from "./modules/market.js";
import { socialRoutes } from "./modules/social.js";

// Minimal in-process metrics, exposed in Prometheus text format at /metrics.
const metrics = { requests: 0, errors5xx: 0, errors4xx: 0, rateLimited: 0, latencyMsSum: 0 };

const publicHost = new URL(config.PUBLIC_URL).host;

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions,
    // Trust exactly TRUST_PROXY hops (hop 0 is the socket peer), never client-supplied ones beyond that.
    trustProxy: config.TRUST_PROXY ? (_addr: string, hop: number) => hop < config.TRUST_PROXY : false,
    bodyLimit: 1_000_000,
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      return typeof incoming === "string" && /^[\w-]{6,64}$/.test(incoming) ? incoming : randomUUID();
    },
  });

  app.decorateRequest("user", null);

  // JSON bodies are kept raw as well, because webhook signatures are computed over the exact bytes.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new AppError(400, "bad_json", "The request body isn't valid JSON."), undefined);
    }
  });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 } });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("X-Request-Id", req.id);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "camera=(self), geolocation=(), microphone=()");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'",
    );
    if (!isDev) reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");

    // One address for the site: www.walashy.com sends people to walashy.com, keeping the path.
    if (req.headers.host === `www.${publicHost}`) return reply.redirect(`${config.PUBLIC_URL.replace(/\/$/, "")}${req.url}`, 301);

    // CSRF defence: state-changing requests must come from our own origin. Session cookies are
    // also SameSite=Lax. Webhooks are authenticated by signature instead.
    const unsafe = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (unsafe && !req.url.startsWith("/api/webhooks/")) {
      const origin = req.headers.origin ?? refererOrigin(req.headers.referer);
      const self = `${req.protocol}://${req.headers.host}`;
      if (origin && origin !== self && !allowedOrigins.includes(origin)) {
        throw new AppError(403, "bad_origin", "Request blocked: unexpected origin.");
      }
      if (!origin && req.url.startsWith("/api/") && !req.headers["x-requested-with"]) {
        throw new AppError(403, "bad_origin", "Request blocked: missing origin.");
      }
    }
    req.user = await loadSession(req.cookies?.[SESSION_COOKIE]);
  });

  app.addHook("onResponse", async (_req, reply) => {
    metrics.requests++;
    metrics.latencyMsSum += reply.elapsedTime;
    if (reply.statusCode >= 500) metrics.errors5xx++;
    else if (reply.statusCode === 429) metrics.rateLimited++;
    else if (reply.statusCode >= 400) metrics.errors4xx++;
  });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    const locale = localeOf(req);
    if (err instanceof AppError) {
      if (err.status === 429) reply.header("Retry-After", String((err.details as { retryAfter?: number })?.retryAfter ?? 60));
      return reply.code(err.status).send({ error: { code: err.code, message: translateError(err.message, locale), details: err.details } });
    }
    const status = (err as FastifyError).statusCode;
    if (status && status < 500) {
      const msg = status === 413 ? "That file is too large." : status === 415 ? "Unsupported content type." : "Invalid request.";
      return reply.code(status).send({ error: { code: (err as FastifyError).code ?? "bad_request", message: translateError(msg, locale) } });
    }
    req.log.error({ err }, "unhandled error");
    reportError(err, req.id);
    return reply.code(500).send({
      error: { code: "internal", message: translateError("Something went wrong on our side. Try again.", locale), requestId: req.id },
    });
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async (_req, reply) => {
    try {
      await pool.query("SELECT 1");
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  app.get("/metrics", async (req, reply) => {
    // Internal endpoint: only reachable from the host itself (put it behind the private network in production).
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) && !isDev) return reply.code(404).send();
    const h = await health();
    reply.header("Content-Type", "text/plain; version=0.0.4");
    return [
      `walashy_http_requests_total ${metrics.requests}`,
      `walashy_http_errors_total{class="5xx"} ${metrics.errors5xx}`,
      `walashy_http_errors_total{class="4xx"} ${metrics.errors4xx}`,
      `walashy_http_rate_limited_total ${metrics.rateLimited}`,
      `walashy_http_latency_ms_sum ${Math.round(metrics.latencyMsSum)}`,
      `walashy_db_up ${h.db === "ok" ? 1 : 0}`,
      `walashy_jobs_ready ${h.queue?.ready ?? -1}`,
      `walashy_jobs_failed ${h.queue?.failed ?? -1}`,
      `walashy_jobs_oldest_ready_seconds ${h.queue?.oldest_ready_sec ?? 0}`,
      `walashy_payment_events_unprocessed ${h.queue?.unprocessed_events ?? -1}`,
      `walashy_db_pool_waiting ${h.pool.waiting}`,
      "",
    ].join("\n");
  });

  await app.register(authRoutes);
  await app.register(profileRoutes);
  await app.register(catalogRoutes);
  await app.register(listingRoutes);
  await app.register(socialRoutes);
  await app.register(marketRoutes);
  await app.register(adminRoutes);
  await app.register(adminInsightRoutes);
  await app.register(adminCatalogRoutes);
  await app.register(bannerRoutes);
  await app.register(supportRoutes);
  await app.register(seoRoutes);
  await app.register(privacyRoutes);

  // Production: serve the built web app, with an SPA fallback for client-side routes.
  const webDist = path.resolve(config.WEB_DIST);
  if (config.SERVE_WEB && existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      // "/" is rendered like every other page (with its own head), not served as the bare index.html.
      index: false,
      setHeaders: (res, file) => {
        res.header("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.method !== "GET" || req.url.startsWith("/api/") || req.url.startsWith("/media/")) {
        return reply.code(404).send({ error: { code: "not_found", message: translateError("Not found.", localeOf(req)) } });
      }
      reply.header("Cache-Control", "no-cache");
      // App routes are real pages: 200, so search engines index them (unknown listings carry noindex instead).
      return reply.code(200).type("text/html; charset=utf-8").send(await renderPage(req.url));
    });
  }

  return app;
}

/** The origin of a Referer header; a malformed one counts as a foreign origin rather than crashing the request. */
function refererOrigin(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return "null";
  }
}

/** Error monitoring adapter: structured log always; optional webhook (e.g. a Sentry/Slack relay). */
function reportError(err: unknown, requestId: string) {
  if (!config.ERROR_WEBHOOK_URL) return;
  const e = err as Error;
  fetch(config.ERROR_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ service: "walashy-api", requestId, name: e?.name, message: String(e?.message ?? "").slice(0, 500) }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}
