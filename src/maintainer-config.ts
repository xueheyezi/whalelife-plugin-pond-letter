/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { SignedSanctionList } from "./types.ts";

export const REPORT_RECIPIENT = "1306091445@qq.com";

export const MAINTAINER_PUBLIC_KEY =
  "MCowBQYDK2VwAyEAVlGyG-wgEiuKFyN6UVDjP5rgnRauL-vx9-IeOV7NUY0";

export const SANCTION_LIST_URL =
  "https://raw.githubusercontent.com/xueheyezi/whalelife-plugin-pond-letter/main/sanctions.json";

export const BUNDLED_SANCTION_LIST: SignedSanctionList = {
  payload: {
    schema: "whalelife.pond.sanction-list.v1",
    version: 1,
    generatedAt: "2026-12-16T16:56:00.000Z",
    entries: [],
  },
  signature:
    "ZMDooswknntIG4o9OTLgoBVpo6Og2la_jusEXKp7h-zaklvZtX5CQ20NcuzFmEoPIn4HWW6s0-E5zJec2-OwDw",
};
