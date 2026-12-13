-- Perbaikan: perbandingan dengan NULL menghasilkan NULL dan CHECK meloloskan NULL,
-- sehingga BUY tanpa quantity sebelumnya lolos. COALESCE(..., FALSE) menutup celah itu.
ALTER TABLE "investment_transactions" DROP CONSTRAINT "investment_transactions_chk";
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_chk"
  CHECK (
    "fee" >= 0 AND "tax" >= 0
    AND COALESCE(CASE "type"
      WHEN 'BUY'      THEN "quantity" > 0 AND "price" >= 0 AND "gross_amount" >= 0
      WHEN 'SELL'     THEN "quantity" > 0 AND "price" >= 0 AND "gross_amount" >= 0
      WHEN 'DIVIDEND' THEN "gross_amount" > 0
      WHEN 'INTEREST' THEN "gross_amount" > 0
      WHEN 'FEE'      THEN "fee" > 0
      WHEN 'SPLIT'    THEN "split_ratio" > 0
    END, FALSE)
  );
