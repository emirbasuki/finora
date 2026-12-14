import { describe, expect, it } from "vitest";
import { buildPowerQueryM, POWER_QUERY_DATASETS_INFO } from "./power-query-template";
import { POWER_QUERY_DATASETS } from "./reports.types";

const TOKEN = "fin_rahasia1234567890";

describe("buildPowerQueryM", () => {
  it.each(POWER_QUERY_DATASETS)("%s: budaya en-US, header Authorization, RelativePath; tanpa token", (dataset) => {
    const m = buildPowerQueryM(dataset, "https://finora.example.com/app?x=1");
    expect(m).toContain('"en-US"');
    expect(m).toContain('Headers = [Authorization = "Bearer " & FinoraToken]');
    expect(m).toContain(`RelativePath = "${POWER_QUERY_DATASETS_INFO[dataset].path}"`);
    expect(m).toContain('BaseUrl = "https://finora.example.com"'); // hanya origin
    expect(m).toContain("Table.FromRecords");
    expect(m).toContain("Table.TransformColumnTypes");
    expect(m).toContain("Json.Document");
    expect(m).not.toContain(TOKEN);
    expect(m).not.toMatch(/token\s*=/i); // token tidak pernah di query string
  });

  it("transaksi mengikuti nextCursor lewat List.Generate", () => {
    const m = buildPowerQueryM("transactions", "http://localhost:3000");
    expect(m).toContain("List.Generate");
    expect(m).toContain("[Page][nextCursor]");
    expect(m).toContain("[cursor = pageCursor]");
  });

  it("opsi masuk sebagai Query, teks di-escape", () => {
    expect(buildPowerQueryM("monthly", "http://localhost:3000", { from: "2026-01", to: "2026-06" })).toContain(
      'Query = [from = "2026-01", to = "2026-06"]',
    );
    expect(buildPowerQueryM("net-worth", "http://localhost:3000", { range: "3y" })).toContain('Query = [range = "3y"]');
    expect(buildPowerQueryM("monthly", "http://localhost:3000", { from: 'a"b' })).toContain('from = "a""b"');
  });

  it("format kolom: uang Currency.Type, rasio Percentage.Type, judul kolom bahasa Indonesia", () => {
    const monthly = buildPowerQueryM("monthly", "http://localhost:3000");
    expect(monthly).toContain('{"income", Currency.Type}');
    expect(monthly).toContain('{"netWorth", Currency.Type}');
    expect(monthly).toContain('{"savingRate", Percentage.Type}');
    expect(monthly).toContain('{"month", type nullable date}');
    expect(monthly).toContain('{"savingRate", "Saving rate"}');
    expect(monthly).toMatch(/in\n {4}Renamed$/);

    // Jumlah dalam mata uang asli akun bisa campuran mata uang: angka biasa, tanpa simbol mata uang.
    const tx = buildPowerQueryM("transactions", "http://localhost:3000");
    expect(tx).toContain('{"amount", type nullable number}');
    expect(tx).toContain('{"amountBase", Currency.Type}');
    expect(tx.indexOf('"entryId"')).toBeGreaterThan(tx.indexOf('"amountBase"')); // ID teknis di akhir

    const cats = buildPowerQueryM("categories", "http://localhost:3000");
    expect(cats).toContain('if _ = "INCOME" then "Pemasukan" else if _ = "EXPENSE" then "Pengeluaran" else _');
    expect(cats).toContain("Table.RenameColumns(Labeled,");
  });

  it("baseUrl bukan http(s) ditolak", () => {
    expect(() => buildPowerQueryM("monthly", "ftp://x.test")).toThrow();
    expect(() => buildPowerQueryM("monthly", "bukan url")).toThrow();
  });

  it("snapshot dataset bulanan", () => {
    expect(buildPowerQueryM("monthly", "https://finora.example.com")).toMatchInlineSnapshot(`
      "// Finora - dataset Bulanan: Pemasukan, pengeluaran, arus kas bersih, saving rate, dan kekayaan per bulan.
      // Buat parameter teks bernama FinoraToken (Home > Manage Parameters) berisi token API Anda.
      // Token wajib punya scope: reports:read. Token dikirim lewat header Authorization, bukan URL.
      let
          BaseUrl = "https://finora.example.com",
          Source = Json.Document(Web.Contents(BaseUrl, [
              RelativePath = "api/v1/reports/monthly",
              Headers = [Authorization = "Bearer " & FinoraToken]
          ])),
          Items = Source[data][items],
          Table = Table.FromRecords(Items, {"month", "income", "expense", "net", "savingRate", "assets", "liabilities", "netWorth"}, MissingField.UseNull),
          Typed = Table.TransformColumnTypes(Table, {{"month", type nullable date}, {"income", Currency.Type}, {"expense", Currency.Type}, {"net", Currency.Type}, {"savingRate", Percentage.Type}, {"assets", Currency.Type}, {"liabilities", Currency.Type}, {"netWorth", Currency.Type}}, "en-US"),
          Renamed = Table.RenameColumns(Typed, {{"month", "Bulan"}, {"income", "Pemasukan"}, {"expense", "Pengeluaran"}, {"net", "Arus kas bersih"}, {"savingRate", "Saving rate"}, {"assets", "Aset"}, {"liabilities", "Liabilitas"}, {"netWorth", "Net worth"}})
      in
          Renamed"
    `);
  });
});
