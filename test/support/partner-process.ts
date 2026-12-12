// A fresh confidential partner process behind the same HTTPS origin.
import { mock } from "node:test";
import express from "express";
import * as oidc from "openid-client";
import { Pool } from "pg";
import { PartnerSessions } from "../../src/partner/sessions.js";
import { partnerAccount, partnerFailure } from "./oidc-partner.js";

mock.timers.enable({ apis: ["Date"], now: Number(process.env.TEST_CLOCK) });
const config = await oidc.discovery(new URL(process.env.TEST_ISSUER!), "partner", {
  client_secret: process.env.TEST_CLIENT_SECRET!, [oidc.clockTolerance]: 0,
}, oidc.ClientSecretBasic(process.env.TEST_CLIENT_SECRET!), { execute: [oidc.enableNonRepudiationChecks] });
const sessions = new PartnerSessions(new Pool(), () => config);
const app = express();
app.get("/account", partnerAccount(sessions, () => config));
app.use(partnerFailure);
const server = app.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") process.send!(address.port);
});
