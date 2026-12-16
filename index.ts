/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context } from "whalelife";
import { PondService } from "./src/service.ts";
import { PondStore } from "./src/store.ts";
import { registerTools } from "./src/tools.ts";
import { registerWeb } from "./src/web.ts";

export async function apply(ctx: Context): Promise<void> {
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store);
  await service.init();
  ctx.effect(() => () => service.dispose());
  registerTools(ctx, service);
  await registerWeb(ctx, service);
  if (typeof ctx.sessions.registerContextProvider === "function") {
    const dispose = ctx.sessions.registerContextProvider(async () => service.contextSummary());
    ctx.effect(() => () => dispose());
  }
  service.start();
  ctx.logger.info("鱼塘来信已加载");
}
