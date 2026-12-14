import type { InsightRule } from "../insights.types";
import { categorySpikeRule } from "./category-spike";
import { debtToAssetRule } from "./debt-to-asset";
import { emergencyFundRule } from "./emergency-fund";
import { goalOffTrackRule } from "./goal-off-track";
import { missingRatesRule } from "./missing-rates";
import { monthlyDeficitRule } from "./monthly-deficit";
import { netWorthTrendRule } from "./net-worth-trend";
import { savingRateRule } from "./saving-rate";

/** Semua aturan insight. Hanya yang `notify` (category-spike, monthly-deficit) dikirim sebagai notifikasi. */
export const INSIGHT_RULES: InsightRule[] = [
  monthlyDeficitRule,
  categorySpikeRule,
  savingRateRule,
  emergencyFundRule,
  debtToAssetRule,
  netWorthTrendRule,
  goalOffTrackRule,
  missingRatesRule,
];

export {
  categorySpikeRule,
  debtToAssetRule,
  emergencyFundRule,
  goalOffTrackRule,
  missingRatesRule,
  monthlyDeficitRule,
  netWorthTrendRule,
  savingRateRule,
};
