import * as dotenv from 'dotenv';
import axios from "axios";
import { Client } from "pg";

dotenv.config();
const BASE_URL = process.env.TCARD_BASE_URL!;
const DATABASE_URL = process.env.DATABASE_URL!;


const ACCESS_KEY_ID = process.env.ACCESS_KEY_ID!;
const SECRET_ACCESS_KEY = process.env.SECRET_ACCESS_KEY!;

if (!BASE_URL) throw new Error("TCARD_BASE_URL não definido no .env");
if (!DATABASE_URL) throw new Error("DATABASE_URL não definido no .env");
if (!ACCESS_KEY_ID) throw new Error("ACCESS_KEY_ID não definido no .env");
if (!SECRET_ACCESS_KEY) throw new Error("SECRET_ACCESS_KEY não definido no .env");

function toISOWithTZ(date: Date) {
  return date.toISOString();
}

async function main() {
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();

  const stateRes = await db.query(
    "SELECT last_created_at FROM tcard_sync_state WHERE id = 1"
  );
  const lastCreatedAt: Date = stateRes.rows[0].last_created_at;

  const gteq = new Date(lastCreatedAt.getTime() + 1000);
  const lteq = new Date();

  let page = 1;
  let maxSeenCreatedAt: Date | null = null;

  while (true) {
    const params = {
      page,
      "q[created_at_gteq]": toISOWithTZ(gteq),
      "q[created_at_lteq]": toISOWithTZ(lteq),
    };


    const resp = await axios.get(BASE_URL, {
      params,
      headers: {
        "TCARD-ACCESS-KEY-ID": ACCESS_KEY_ID,
        "TCARD-SECRET-ACCESS-KEY": SECRET_ACCESS_KEY,
        Accept: "application/json",
      },
      timeout: 30000,
    });

    const meta = resp.data?.meta;
    const data = resp.data?.data ?? [];

    if (!Array.isArray(data) || data.length === 0) {
      break;
    }


    await db.query("BEGIN");

    try {
      for (const item of data) {
        const createdAt = new Date(item.created_at);
        if (!maxSeenCreatedAt || createdAt > maxSeenCreatedAt) {
          maxSeenCreatedAt = createdAt;
        }

    
        const protocol = String(item.protocol_number ?? "");
        const vehicle = String(item.equipment_field_for_display_value ?? "");

    
        const typeFuel = String(item.type ?? "");

    
        const buyerCpf = String(item.buyer_cpf ?? "").replace(/\D/g, "");

    
        const clientCnpj = String(item.client_branch_cnpj ?? "").replace(/\D/g, "");
        const estabCnpj = String(item.establishment_cnpj ?? "").replace(/\D/g, "");

        await db.query(
          `
          INSERT INTO extern_fuelsupplies (
            protocolo_number,
            vehicle,
            responsible,
            buyer_full_name,
            buyer_cpf,
            type_fuel,
            origin,
            client_branch_official_name,
            client_branch_cnpj,
            first_government_allocation_office_number,
            establishment_official_name,
            establishment_cnpj,
            observations,
            line_items,
            created_at,
            payment_method_id
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16
          )
          ON CONFLICT (protocolo_number) DO UPDATE SET
            vehicle = EXCLUDED.vehicle,
            responsible = EXCLUDED.responsible,
            buyer_full_name = EXCLUDED.buyer_full_name,
            buyer_cpf = EXCLUDED.buyer_cpf,
            type_fuel = EXCLUDED.type_fuel,
            origin = EXCLUDED.origin,
            client_branch_official_name = EXCLUDED.client_branch_official_name,
            client_branch_cnpj = EXCLUDED.client_branch_cnpj,
            first_government_allocation_office_number = EXCLUDED.first_government_allocation_office_number,
            establishment_official_name = EXCLUDED.establishment_official_name,
            establishment_cnpj = EXCLUDED.establishment_cnpj,
            observations = EXCLUDED.observations,
            line_items = EXCLUDED.line_items,
            created_at = EXCLUDED.created_at
          `,
          [
            protocol,
            vehicle,
            item.responsible,
            item.buyer_full_name,
            buyerCpf,
            typeFuel,
            item.origin,
            item.client_branch_official_name,
            clientCnpj,
            item.first_government_allocation_office_number,
            item.establishment_official_name,
            estabCnpj,
            item.observations,
            JSON.stringify(item.line_items ?? []),
            createdAt.toISOString(),
            1
          ]
        );
      }

      await db.query("COMMIT");
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    }

    const totalPages = Number(meta?.total_pages ?? page);
    if (page >= totalPages) break;
    page++;
  }

  if (maxSeenCreatedAt) {
    await db.query(
      "UPDATE tcard_sync_state SET last_created_at = $1 WHERE id = 1",
      [maxSeenCreatedAt.toISOString()]
    );
  }

  await db.end();

  console.log("Sync OK", {
    from: gteq.toISOString(),
    to: lteq.toISOString(),
    last_saved: maxSeenCreatedAt?.toISOString() ?? null,
  });
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});
