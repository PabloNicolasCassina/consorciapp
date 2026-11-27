import { defineTool } from "eve/tools";
import { z } from "zod";
import { resolve } from "node:path";
import { openStore } from "../../src/store.mjs";
import { requireStaff } from "../../src/domain.mjs";
import { accountForAssistant } from "../../src/ai-account.mjs";

export default defineTool({
  description: "Consultar el saldo y los movimientos reales de una unidad. Solo personal autorizado.",
  inputSchema: z.object({ unitId: z.string() }),
  execute({ unitId }, ctx) {
    const store = openStore(process.env.DATABASE_PATH || resolve(process.cwd(), "data/consorcio.sqlite"));
    try { requireStaff(store.read(), ctx.session.auth.current?.principalId); return accountForAssistant(store.read(), unitId); }
    finally { store.close(); }
  },
});
