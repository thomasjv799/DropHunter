import { Container, getContainer } from "@cloudflare/containers";

// Worker secrets, uploaded by infra/deploy, plus the optional SSO_MODE variable.
type Settings = {
  DATABASE_URL: string;
  DB_SCHEMA: string;
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
  WEB_SECRET_KEY: string;
  OWNER_ID: string;
  ITAD_API_KEY: string;
  SSO_MODE?: string;
};

type Env = Settings & {
  WEB: DurableObjectNamespace<DropHunterWeb>;
  VERSION: WorkerVersionMetadata;
};

export class DropHunterWeb extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "10m";

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = {
      DATABASE_URL: env.DATABASE_URL,
      DB_SCHEMA: env.DB_SCHEMA,
      SUPABASE_URL: env.SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
      WEB_SECRET_KEY: env.WEB_SECRET_KEY,
      OWNER_ID: env.OWNER_ID,
      ITAD_API_KEY: env.ITAD_API_KEY,
      ...(env.SSO_MODE ? { SSO_MODE: env.SSO_MODE } : {}),
    };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === "http:" && url.hostname !== "localhost") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    // One container per deployed version. A running container keeps the settings it
    // started with, so a new version must not reuse the old one; that one goes to sleep.
    const response = await getContainer(env.WEB, env.VERSION.id).fetch(request);
    const secured = new Response(response.body, response);
    secured.headers.set("Strict-Transport-Security", "max-age=31536000");
    return secured;
  },
} satisfies ExportedHandler<Env>;
