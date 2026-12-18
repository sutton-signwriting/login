// A private HTTPS origin with its own certificate, like the service's nginx frontend.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:https";
import type { RequestListener } from "node:http";
import type { TestContext } from "node:test";
import { Agent } from "undici";

export async function httpsOrigin(t: TestContext, host: string, handler: RequestListener) {
  const directory = await mkdtemp(join(tmpdir(), "login-tls-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = join(directory, "key.pem");
  const certFile = join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=" + host,
    "-addext", "subjectAltName=IP:" + host, "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
  const cert = await readFile(certFile);
  const server = createServer({ key: await readFile(keyFile), cert }, handler).listen(0, host);
  // Chromium can preconnect for assets without sending a request. Close those
  // sockets before waiting for the HTTPS listener, which is torn down before the browser.
  t.after(() => {
    const closing = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    return closing;
  });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing HTTPS listener");
  const origin = "https://" + host + ":" + address.port;
  const dispatcher = new Agent({ connect: { ca: cert } });
  t.after(() => dispatcher.close());
  function request(url: string, init?: RequestInit) {
    const destination = new URL(url, origin);
    if (destination.origin !== origin) throw Error("Unexpected test destination");
    return fetch(destination, { ...init, redirect: "manual", dispatcher } as RequestInit);
  }
  return { origin, request, certFile };
}
