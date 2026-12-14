import { describe, expect, it } from "vitest";
import { dateOnly as d } from "@/lib/dates";
import { money, ZERO } from "@/lib/money";
import {
  defaultUnit,
  metrics,
  positionAt,
  priceAt,
  proposeEvents,
  replay,
  sortEvents,
  tradeCash,
  tradeGross,
  type InvestmentEvent,
} from "./investments.calculations";

let seq = 0;
/** createdAt naik terus agar urutan input = urutan pembuatan, kecuali ditentukan. */
function ev(type: InvestmentEvent["type"], date: string, f: Partial<InvestmentEvent> = {}): InvestmentEvent {
  seq += 1;
  return { id: `e${String(seq).padStart(4, "0")}`, type, date: d(date), createdAt: new Date(2026, 0, 1, 0, 0, seq), ...f };
}
const buy = (date: string, quantity: string, price: string, fee = "0", tax = "0", f: Partial<InvestmentEvent> = {}) =>
  ev("BUY", date, { quantity, price, fee, tax, ...f });
const sell = (date: string, quantity: string, price: string, fee = "0", tax = "0", f: Partial<InvestmentEvent> = {}) =>
  ev("SELL", date, { quantity, price, fee, tax, ...f });
const split = (date: string, ratio: string) => ev("SPLIT", date, { splitRatio: ratio });
const dividend = (date: string, gross: string, tax = "0", fee = "0") => ev("DIVIDEND", date, { grossAmount: gross, tax, fee });

function run(events: InvestmentEvent[]) {
  const r = replay(events);
  if (!r.ok) throw new Error(`replay ditolak: ${JSON.stringify(r.error)}`);
  return r;
}

describe("tradeGross & tradeCash", () => {
  it("gross dibulatkan 4 desimal half-up", () => {
    expect(tradeGross("3", "100").toString()).toBe("300");
    expect(tradeGross("0.00012345", "1000000000").toString()).toBe("123450");
    expect(tradeGross("1.00005", "1").toFixed(4)).toBe("1.0001");
  });
  it("arus kas per tipe", () => {
    expect(tradeCash("BUY", { gross: "1000", fee: "5", tax: "1" }).toString()).toBe("-1006");
    expect(tradeCash("SELL", { gross: "1000", fee: "5", tax: "1" }).toString()).toBe("994");
    expect(tradeCash("DIVIDEND", { gross: "100", tax: "10", fee: "0" }).toString()).toBe("90");
    expect(tradeCash("SPLIT", { gross: "0" }).isZero()).toBe(true);
  });
});

describe("replay: beli bertahap", () => {
  it("rata-rata tertimbang termasuk fee", () => {
    const r = run([buy("2026-01-01", "100", "1000", "100"), buy("2026-01-02", "300", "2000", "200")]);
    // cost = 100.100 + 600.200 = 700.300; qty 400
    expect(r.state.quantity.toString()).toBe("400");
    expect(r.state.cost.toString()).toBe("700300");
    expect(r.state.invested.toString()).toBe("700300");
    expect(r.steps[1]!.avgCost!.toString()).toBe("1750.75");
    expect(r.steps[0]!.cashFlow!.toString()).toBe("-100100");
  });
});

describe("replay: jual sebagian", () => {
  it("realized = proceeds - avg x q, avg tetap", () => {
    const r = run([buy("2026-01-01", "100", "1000"), buy("2026-01-02", "100", "2000"), sell("2026-01-03", "50", "2500")]);
    // avg = 300000/200 = 1500; proceeds = 125000; costOut = 75000
    const s = r.steps[2]!;
    expect(s.realized!.toString()).toBe("50000");
    expect(s.avgCost!.toString()).toBe("1500");
    expect(r.state.quantity.toString()).toBe("150");
    expect(r.state.cost.toString()).toBe("225000");
    expect(r.state.realized.toString()).toBe("50000");
    expect(s.cashFlow!.toString()).toBe("125000");
  });
  it("fee dan pajak jual mengurangi proceeds", () => {
    const r = run([buy("2026-01-01", "100", "1000", "10", "0"), sell("2026-01-02", "100", "1200", "20", "5")]);
    // cost 100010; proceeds 120000-25=119975 ; realized 19965
    expect(r.state.realized.toString()).toBe("19965");
    expect(r.steps[1]!.cashFlow!.toString()).toBe("119975");
  });
});

describe("replay: jual habis lalu beli lagi", () => {
  it("modal berjalan reset ke 0, invested tetap akumulatif", () => {
    const r = run([buy("2026-01-01", "10", "100"), sell("2026-01-02", "10", "150"), buy("2026-01-03", "5", "200")]);
    expect(r.steps[1]!.state.quantity.isZero()).toBe(true);
    expect(r.steps[1]!.state.cost.isZero()).toBe(true);
    expect(r.steps[1]!.avgCost).toBeNull();
    expect(r.state.cost.toString()).toBe("1000");
    expect(r.state.quantity.toString()).toBe("5");
    expect(r.state.realized.toString()).toBe("500");
    expect(r.state.invested.toString()).toBe("2000");
  });
});

describe("replay: split", () => {
  it("split 1:5 mengalikan kuantitas, modal tetap, lalu jual", () => {
    const r = run([buy("2026-01-01", "10", "1000"), split("2026-02-01", "5"), sell("2026-02-02", "20", "300")]);
    // qty 50, cost 10000 -> avg 200; costOut 4000; proceeds 6000
    expect(r.steps[1]!.state.quantity.toString()).toBe("50");
    expect(r.steps[1]!.state.cost.toString()).toBe("10000");
    expect(r.steps[1]!.avgCost!.toString()).toBe("200");
    expect(r.state.realized.toString()).toBe("2000");
    expect(r.state.quantity.toString()).toBe("30");
  });
  it("reverse split 0.2 lalu jual", () => {
    const r = run([buy("2026-01-01", "100", "10"), split("2026-02-01", "0.2"), sell("2026-02-02", "20", "60")]);
    // qty 20 cost 1000 -> jual semua: proceeds 1200
    expect(r.steps[1]!.state.quantity.toString()).toBe("20");
    expect(r.state.quantity.isZero()).toBe(true);
    expect(r.state.realized.toString()).toBe("200");
  });
  it("kuantitas setelah split pecahan dibulatkan ke 10 desimal sehingga bisa dijual habis", () => {
    const r = run([buy("2026-01-01", "1234.5678", "10"), split("2026-02-01", "0.33333333")]);
    // 1234,5678 × 0,33333333 = 411,522595884774 → 411,5225958848 (10 desimal)
    expect(r.state.quantity.toString()).toBe("411.5225958848");
    const all = run([buy("2026-01-01", "1234.5678", "10"), split("2026-02-01", "0.33333333"), sell("2026-02-02", "411.5225958848", "30")]);
    expect(all.state.quantity.isZero()).toBe(true);
    expect(all.state.cost.isZero()).toBe(true);
  });
  it("split saat belum punya aset tidak mengubah apa pun", () => {
    const r = run([split("2026-01-01", "3"), buy("2026-01-02", "10", "10")]);
    expect(r.state.quantity.toString()).toBe("10");
  });
});

describe("replay: dividen", () => {
  it("dividen bersih = gross - pajak - fee; tidak mengubah posisi", () => {
    const r = run([buy("2026-01-01", "10", "100"), dividend("2026-02-01", "100", "10", "2")]);
    expect(r.state.dividends.toString()).toBe("88");
    expect(r.state.quantity.toString()).toBe("10");
    expect(r.state.cost.toString()).toBe("1000");
    expect(r.steps[1]!.cashFlow!.toString()).toBe("88");
  });
});

describe("replay: pembulatan", () => {
  it("beli 3 @100 fee 1, jual 1 lalu 2: Σ realized = Σ proceeds - Σ cost persis", () => {
    const r = run([buy("2026-01-01", "3", "100", "1"), sell("2026-01-02", "1", "150"), sell("2026-01-03", "2", "160")]);
    // cost 301; proceeds 150 + 320 = 470; realized total = 169 persis
    expect(r.state.realized.toString()).toBe("169");
    expect(r.state.quantity.isZero()).toBe(true);
    expect(r.state.cost.isZero()).toBe(true);
    const sumSteps = r.steps.reduce((s, x) => s.plus(x.realized ?? ZERO), ZERO);
    expect(sumSteps.eq(r.state.realized)).toBe(true);
  });
  it("jual bertahap sampai habis dengan pembagian tak habis: cost akhir tepat 0", () => {
    const r = run([
      buy("2026-01-01", "7", "100", "1"),
      sell("2026-01-02", "2", "120"),
      sell("2026-01-03", "3", "130"),
      sell("2026-01-04", "2", "140"),
    ]);
    // cost 701; proceeds 240+390+280=910; realized 209
    expect(r.state.cost.isZero()).toBe(true);
    expect(r.state.realized.toString()).toBe("209");
  });
  it("crypto pecahan kecil x harga besar", () => {
    const r = run([buy("2026-01-01", "0.00012345", "1000000000"), sell("2026-01-02", "0.00005", "1100000000")]);
    // cost 123450; costOut = 123450 x 0.00005/0.00012345 = 50000; proceeds 55000
    expect(r.state.realized.toString()).toBe("5000");
    expect(r.state.quantity.toString()).toBe("0.00007345");
    expect(r.state.cost.toString()).toBe("73450");
  });
  it("menjual seluruh kuantitas pecahan 10 desimal diterima (perbandingan persis)", () => {
    const r = run([buy("2026-01-01", "0.0000000001", "10000000"), sell("2026-01-02", "0.0000000001", "20000000")]);
    expect(r.state.quantity.isZero()).toBe(true);
  });
});

describe("urutan peristiwa", () => {
  it("SPLIT lebih dulu dalam hari yang sama, lalu createdAt, lalu id", () => {
    const b = buy("2026-02-01", "10", "100");
    const s = split("2026-02-01", "2");
    const sorted = sortEvents([b, s]);
    expect(sorted.map((e) => e.type)).toEqual(["SPLIT", "BUY"]);
    // BUY di hari split berada setelah split: kuantitas tidak ikut dikali
    expect(run([b, s]).state.quantity.toString()).toBe("10");
  });
  it("createdAt menentukan: jual yang dibuat sebelum beli di hari sama ditolak", () => {
    const t = new Date(2026, 0, 1);
    const s = sell("2026-02-01", "5", "10", "0", "0", { createdAt: new Date(t.getTime()) });
    const b = buy("2026-02-01", "10", "10", "0", "0", { createdAt: new Date(t.getTime() + 1000) });
    expect(replay([b, s]).ok).toBe(false);
    const b2 = buy("2026-02-01", "10", "10", "0", "0", { createdAt: new Date(t.getTime() - 1000) });
    expect(replay([b2, s]).ok).toBe(true);
  });
  it("createdAt sama: id menentukan secara deterministik", () => {
    const t = new Date(2026, 0, 1);
    const a = buy("2026-02-01", "1", "1", "0", "0", { id: "a", createdAt: t });
    const b = buy("2026-02-01", "1", "1", "0", "0", { id: "b", createdAt: t });
    expect(sortEvents([b, a]).map((e) => e.id)).toEqual(["a", "b"]);
  });
});

describe("SELL melebihi kepemilikan ditolak", () => {
  it("langsung", () => {
    const sale = sell("2026-01-02", "11", "10");
    const r = replay([buy("2026-01-01", "10", "10"), sale]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.eventId).toBe(sale.id);
      expect(r.error.date).toBe("2026-01-02");
      expect(r.error.held.toString()).toBe("10");
      expect(r.error.requested.toString()).toBe("11");
    }
  });
  it("selisih sangat kecil pun ditolak (tanpa toleransi)", () => {
    expect(replay([buy("2026-01-01", "1", "10"), sell("2026-01-02", "1.0000000001", "10")]).ok).toBe(false);
  });
  it("tanpa kepemilikan sama sekali: held 0", () => {
    const r = replay([sell("2026-01-02", "1", "10")]);
    expect(!r.ok && r.error.held.isZero()).toBe(true);
  });
  const base = () => {
    const b1 = buy("2026-01-01", "10", "10");
    const b2 = buy("2026-01-05", "10", "10");
    const s1 = sell("2026-01-10", "15", "12");
    return { b1, b2, s1, all: [b1, b2, s1] };
  };
  it("akibat menghapus BUY lama", () => {
    const { b1, all } = base();
    expect(replay(proposeEvents(all, { remove: b1.id })).ok).toBe(false);
  });
  it("akibat mengurangi kuantitas BUY lama", () => {
    const { b2, all } = base();
    const smaller = { ...b2, quantity: "4" };
    expect(replay(proposeEvents(all, { remove: b2.id, add: smaller })).ok).toBe(false);
    expect(replay(proposeEvents(all, { remove: b2.id, add: { ...b2, quantity: "5" } })).ok).toBe(true);
  });
  it("akibat memajukan SELL sebelum BUY kedua", () => {
    const { s1, all } = base();
    expect(replay(proposeEvents(all, { remove: s1.id, add: { ...s1, date: d("2026-01-03") } })).ok).toBe(false);
  });
  it("akibat mengubah rasio split", () => {
    const b = buy("2026-01-01", "10", "10");
    const sp = split("2026-01-02", "5");
    const s = sell("2026-01-03", "40", "10");
    expect(replay([b, sp, s]).ok).toBe(true);
    expect(replay(proposeEvents([b, sp, s], { remove: sp.id, add: { ...sp, splitRatio: "2" } })).ok).toBe(false);
    expect(replay(proposeEvents([b, sp, s], { remove: sp.id })).ok).toBe(false);
  });
  it("proposeEvents tidak memodifikasi daftar asal", () => {
    const { b1, all } = base();
    proposeEvents(all, { remove: b1.id });
    expect(all).toHaveLength(3);
  });
});

describe("positionAt", () => {
  it("posisi pada akhir tanggal; sebelum peristiwa pertama kosong", () => {
    const r = run([buy("2026-01-10", "10", "10"), split("2026-01-20", "2"), sell("2026-01-20", "5", "10")]);
    expect(positionAt(r.steps, d("2026-01-09")).quantity.isZero()).toBe(true);
    expect(positionAt(r.steps, d("2026-01-10")).quantity.toString()).toBe("10");
    expect(positionAt(r.steps, d("2026-01-19")).quantity.toString()).toBe("10");
    expect(positionAt(r.steps, d("2026-01-20")).quantity.toString()).toBe("15");
    expect(positionAt(r.steps, d("2030-01-01")).quantity.toString()).toBe("15");
  });
});

describe("priceAt", () => {
  const prices = [
    { date: d("2026-01-10"), price: "1000" },
    { date: d("2026-03-10"), price: "1200" },
  ];
  const trades = [
    { date: d("2026-01-05"), price: "900" },
    { date: d("2026-02-05"), price: "950" },
  ];
  it("harga manual terakhir <= tanggal bila tidak ada transaksi yang lebih baru", () => {
    const q = priceAt({ prices, trades, splits: [], asOf: d("2026-01-31") })!;
    expect(q).toMatchObject({ source: "PRICE", date: "2026-01-10" });
    expect(q.price.toString()).toBe("1000");
    expect(priceAt({ prices, trades, splits: [], asOf: d("2026-03-10") })!.price.toString()).toBe("1200");
  });
  it("harga transaksi yang lebih baru mengalahkan harga manual lama", () => {
    const q = priceAt({ prices, trades, splits: [], asOf: d("2026-03-09") })!;
    expect(q).toMatchObject({ source: "TRADE", date: "2026-02-05" });
    expect(q.price.toString()).toBe("950");
  });
  it("tanggal sama: harga manual menang", () => {
    const q = priceAt({
      prices: [{ date: d("2026-02-05"), price: "999" }],
      trades,
      splits: [],
      asOf: d("2026-02-05"),
    })!;
    expect(q).toMatchObject({ source: "PRICE", date: "2026-02-05" });
    expect(q.price.toString()).toBe("999");
  });
  it("tanpa harga manual <= tanggal: fallback harga transaksi terakhir", () => {
    const q = priceAt({ prices, trades, splits: [], asOf: d("2026-01-09") })!;
    expect(q).toMatchObject({ source: "TRADE", date: "2026-01-05" });
    expect(q.price.toString()).toBe("900");
    expect(priceAt({ prices: [], trades, splits: [], asOf: d("2026-12-31") })!.price.toString()).toBe("950");
  });
  it("tidak ada harga sama sekali: null", () => {
    expect(priceAt({ prices, trades, splits: [], asOf: d("2025-12-31") })).toBeNull();
    expect(priceAt({ prices: [], trades: [], splits: [], asOf: d("2026-12-31") })).toBeNull();
  });
  it("disesuaikan split yang jatuh setelah tanggal harga dan <= asOf", () => {
    const splits = [{ date: d("2026-02-01"), ratio: "5" }];
    expect(priceAt({ prices, trades: [], splits, asOf: d("2026-01-31") })!.price.toString()).toBe("1000"); // split belum terjadi
    expect(priceAt({ prices, trades: [], splits, asOf: d("2026-02-15") })!.price.toString()).toBe("200"); // 1000 / 5
    expect(priceAt({ prices, trades: [], splits, asOf: d("2026-03-15") })!.price.toString()).toBe("1200"); // harga sesudah split
    const trade = priceAt({ prices: [], trades, splits, asOf: d("2026-02-15") })!;
    expect(trade.price.toString()).toBe("950"); // 02-05 sudah setelah split 02-01 -> tidak disesuaikan
    const before = priceAt({ prices: [], trades: [{ date: d("2026-01-05"), price: "900" }], splits, asOf: d("2026-02-15") })!;
    expect(before.price.toString()).toBe("180"); // 900 sebelum split -> 900 / 5
  });
  it("harga trade sebelum split disesuaikan; dua split berantai; reverse split", () => {
    const splits = [
      { date: d("2026-02-01"), ratio: "2" },
      { date: d("2026-02-10"), ratio: "5" },
    ];
    const q = priceAt({ prices: [{ date: d("2026-01-10"), price: "1000" }], trades: [], splits, asOf: d("2026-03-01") })!;
    expect(q.price.toString()).toBe("100");
    const rev = priceAt({ prices: [{ date: d("2026-01-10"), price: "10" }], trades: [], splits: [{ date: d("2026-02-01"), ratio: "0.1" }], asOf: d("2026-03-01") })!;
    expect(rev.price.toString()).toBe("100");
  });
  it("harga 0 adalah harga yang sah", () => {
    const q = priceAt({ prices: [{ date: d("2026-01-10"), price: "0" }], trades, splits: [], asOf: d("2026-01-11") })!;
    expect(q.source).toBe("PRICE");
    expect(q.price.isZero()).toBe(true);
  });
});

describe("metrics", () => {
  it("nilai pasar, unrealized, total return, ROI", () => {
    const r = run([buy("2026-01-01", "100", "1000", "100"), sell("2026-01-02", "40", "1500"), dividend("2026-01-03", "1000")]);
    // cost 100100 -> costOut 40040, realized 60000-40040 = 19960; sisa qty 60 cost 60060
    const m = metrics(r.state, "1200");
    expect(m.marketValue!.toString()).toBe("72000");
    expect(m.unrealized!.toString()).toBe("11940");
    expect(m.avgCost!.toString()).toBe("1001");
    expect(m.totalReturn!.toString()).toBe("32900"); // 19960 + 11940 + 1000
    expect(m.roi!.toDecimalPlaces(6).toString()).toBe("0.328671"); // 32900 / 100100
  });
  it("ROI null bila invested 0 (hanya dividen)", () => {
    const r = run([dividend("2026-01-01", "100")]);
    const m = metrics(r.state, null);
    expect(m.roi).toBeNull();
    expect(m.marketValue!.isZero()).toBe(true);
    expect(m.totalReturn!.toString()).toBe("100");
  });
  it("tanpa harga dan masih memegang aset: nilai pasar & turunannya null", () => {
    const r = run([buy("2026-01-01", "10", "10")]);
    const m = metrics(r.state, null);
    expect(m.marketValue).toBeNull();
    expect(m.unrealized).toBeNull();
    expect(m.totalReturn).toBeNull();
    expect(m.roi).toBeNull();
    expect(m.avgCost!.toString()).toBe("10");
  });
  it("harga 0: nilai 0, rugi penuh", () => {
    const r = run([buy("2026-01-01", "10", "10")]);
    const m = metrics(r.state, "0");
    expect(m.marketValue!.isZero()).toBe(true);
    expect(m.unrealized!.toString()).toBe("-100");
    expect(m.roi!.toString()).toBe("-1");
  });
  it("kuantitas 0: avgCost null, nilai pasar 0 tanpa butuh harga", () => {
    const r = run([buy("2026-01-01", "10", "10"), sell("2026-01-02", "10", "12")]);
    const m = metrics(r.state, null);
    expect(m.avgCost).toBeNull();
    expect(m.marketValue!.isZero()).toBe(true);
    expect(m.totalReturn!.toString()).toBe("20");
    expect(m.roi!.toString()).toBe("0.2");
  });
});

describe("defaultUnit", () => {
  it("satuan bawaan per kelas aset", () => {
    expect(defaultUnit("ID_STOCK")).toBe("SHARE");
    expect(defaultUnit("US_STOCK")).toBe("SHARE");
    expect(defaultUnit("ETF")).toBe("SHARE");
    expect(defaultUnit("MUTUAL_FUND")).toBe("UNIT");
    expect(defaultUnit("GOLD")).toBe("GRAM");
    expect(defaultUnit("CRYPTO")).toBe("COIN");
    expect(defaultUnit("BOND")).toBe("NOMINAL");
    expect(defaultUnit("SUKUK")).toBe("NOMINAL");
    expect(defaultUnit("DEPOSIT")).toBe("NOMINAL");
    expect(defaultUnit("OTHER")).toBe("UNIT");
  });
});

describe("money() dan hasil bagi", () => {
  it("hasil bagi presisi penuh harus dibulatkan sebelum dipakai money() lagi", () => {
    const x = money("301").dividedBy(3);
    expect(() => money(x.toString())).toThrow(RangeError);
    expect(money(x.toDecimalPlaces(4)).toFixed(4)).toBe("100.3333");
  });
});
