import { eveChannel } from "eve/channels/eve";
import type { AuthFn } from "eve/channels/auth";
import { timingSafeEqual } from "node:crypto";

const officeAuth: AuthFn<Request> = async (request) => {
  const expected = process.env.APP_ADMIN_TOKEN;
  const actual = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!expected || !actual || !process.env.EVE_OPERATOR_ID) return null;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { authenticator: "consorcio-office", principalId: process.env.EVE_OPERATOR_ID, principalType: "user", attributes: {} };
};

export default eveChannel({
  auth: [officeAuth],
});
