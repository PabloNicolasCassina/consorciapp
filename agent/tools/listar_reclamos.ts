import { defineTool } from "eve/tools";
import { z } from "zod";
import { resolve } from "node:path";
import { openStore } from "../../src/store.mjs";
import { requireStaff } from "../../src/domain.mjs";

export default defineTool({
  description: "Listar reclamos abiertos de la oficina, con unidad, prioridad y estado.",
  inputSchema: z.object({}),
  execute(_, ctx) {
    const store = openStore(process.env.DATABASE_PATH || resolve(process.cwd(), "data/consorcio.sqlite"));
    try { const s = store.read(); requireStaff(s, ctx.session.auth.current?.principalId); return s.claims.filter((c: { status: string }) => c.status !== "resuelto"); }
    finally { store.close(); }
  },
});
