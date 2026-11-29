import { getPool } from "../lib/db";
import { errorMessage } from "../lib/log";
import { cleanSmokeData } from "../lib/ops/smoke-cleanup";
import { closeRedis } from "../lib/redis";

/**
 * Removes what the staging smoke suite (smoke/) created: customers on the smoke email subdomain, their orders and
 * sessions. Counts only unless --yes is passed.
 *
 *   npm run smoke:cleanup -- smoke.powermealstj.com          # dry run
 *   npm run smoke:cleanup -- smoke.powermealstj.com --yes
 */
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--yes");
  const domain = args.find((arg) => !arg.startsWith("--")) ?? process.env.SMOKE_EMAIL_DOMAIN;
  const result = await cleanSmokeData(domain ?? "", { apply });
  console.log(
    `${apply ? "Deleted" : "Would delete"} ${result.users} users, ${result.orders} orders and ${result.sessions} sessions on ${domain}.` +
      (apply ? "" : " Pass --yes to delete."),
  );
}

main()
  .catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await getPool().end();
    closeRedis();
  });
