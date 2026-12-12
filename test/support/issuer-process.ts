import { startLogin } from "../../src/server.js";

const server = startLogin(0);
server.once("listening", () => {
  const address = server.address();
  if (address && typeof address === "object") process.send!(address.port);
});
