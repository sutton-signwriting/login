import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { PoolConfig } from "pg";

export async function operatorFixture(t: TestContext, config: PoolConfig) {
  const root = await mkdtemp(join(tmpdir(), "login-operator-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const journal = join(root, "journal");
  await writeFile(join(root, "systemd-cat"), '#!/bin/sh\ncat >> "$TEST_JOURNAL"\n', { mode: 0o700 });
  const mailbox = join(root, "mail");
  const capture = join(root, "capture-mail.mjs");
  await writeFile(capture, `import { appendFileSync } from "node:fs";
    import os from "node:os";
    import { syncBuiltinESMExports } from "node:module";
    const identity = os.userInfo();
    os.userInfo = () => ({ ...identity, username: "synthetic-operator" });
    syncBuiltinESMExports();
    globalThis.fetch = async (url, init) => {
      if (url !== "https://api.resend.com/emails") throw Error("Unexpected mail transport");
      if (process.env.TEST_MAIL_FAILURE) return Response.json({ name: "daily_quota_exceeded" }, { status: 429 });
      appendFileSync(process.env.TEST_MAILBOX, init.body + "\\n");
      return new Response("{}", { status: 200 });
    };`);
  let failMail = false;
  return {
    setMailFailure(value: boolean) { failMail = value; },
    async lastMail() {
      const lines = (await readFile(mailbox, "utf8")).trim().split("\n");
      return JSON.parse(lines.at(-1)!) as { to: string; text: string };
    },
    journal: () => readFile(journal, "utf8"),
    run(...args: string[]) {
      return spawnSync(process.execPath, ["--import", capture, "dist/src/operator.js", ...args], { encoding: "utf8", timeout: 10000,
        env: { ...process.env, PATH: root + ":" + process.env.PATH, TEST_JOURNAL: journal,
          LOGIN_OIDC_FILE: "", LOGIN_ORIGIN: "https://login.example.test", LOGIN_MAIL_FROM: "login@example.test",
          RESEND_API_KEY: "synthetic-mail-key", TEST_MAILBOX: mailbox, TEST_MAIL_FAILURE: failMail ? "1" : "", DATABASE_URL: "", PGHOST: config.host, PGUSER: config.user, PGDATABASE: config.database,
          PGPORT: String(config.port) } });
    },
  };
}
