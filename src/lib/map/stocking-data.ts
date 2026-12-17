/**
 * Loads stocking for the provinces that are turned on and merges the pins.
 */

import {
  fetchAllStockingRecords,
  groupByWaterbody,
  type StockingRecord,
  type WaterbodyGroup,
} from "@/lib/map/geohub";
import { fetchAlbertaStockingRecords } from "@/lib/map/alberta-stocking";
import { fetchBritishColumbiaStockingRecords } from "@/lib/map/bc-stocking";
import { fetchManitobaStockingRecords } from "@/lib/map/manitoba-stocking";
import { fetchNewBrunswickStockingRecords } from "@/lib/map/new-brunswick-stocking";
import { fetchNovaScotiaStockingRecords } from "@/lib/map/nova-scotia-stocking";
import { getQuebecStockingRecords } from "@/lib/map/quebec-stocking";
import { fetchSaskatchewanStockingRecords } from "@/lib/map/saskatchewan-stocking";
import type { StockingProvince } from "@/lib/map/stocking-provinces";
import { getYukonStockingRecords } from "@/lib/map/yukon-stocking";

export type StockingLoadResult = {
  records: StockingRecord[];
  groups: WaterbodyGroup[];
};

type Loader = (
  years: number,
  onProgress?: (loaded: number) => void,
) => Promise<StockingRecord[]>;

const LOADERS: [StockingProvince, Loader][] = [
  ["ON", fetchAllStockingRecords],
  ["MB", fetchManitobaStockingRecords],
  ["SK", fetchSaskatchewanStockingRecords],
  ["AB", fetchAlbertaStockingRecords],
  ["BC", fetchBritishColumbiaStockingRecords],
  ["YT", async () => getYukonStockingRecords()],
  ["QC", async () => getQuebecStockingRecords()],
  ["NB", fetchNewBrunswickStockingRecords],
  ["NS", fetchNovaScotiaStockingRecords],
];

export async function fetchStockingForProvinces(
  provinces: Iterable<StockingProvince>,
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingLoadResult> {
  const enabled = new Set(provinces);
  const parts: StockingRecord[] = [];

  for (const [code, load] of LOADERS) {
    if (!enabled.has(code)) continue;
    parts.push(...(await load(years, onProgress)));
  }

  return {
    records: parts,
    groups: groupByWaterbody(parts),
  };
}
