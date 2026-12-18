import { mock } from "node:test";
import { startLogin } from "../../src/server.js";

if (process.env.TEST_CLOCK) {
  mock.timers.enable({ apis: ["Date"], now: Number(process.env.TEST_CLOCK) });
  process.on("message", (time: number) => {
    mock.timers.setTime(time);
    process.send!(time);
  });
}

const server = startLogin(0, {}, { sendMail: async message => { process.send!(message); } });
server.once("listening", () => {
  const address = server.address();
  if (address && typeof address === "object") process.send!(address.port);
});
