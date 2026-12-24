-- 1 VND = 0.00003839137... USD. With 8 decimals the cached rate differed from the fetched one (26,048 against 26,045 đồng),
-- so two pages showed two rates. Only widens the column; the previous code keeps working. Safe to run twice.
ALTER TABLE "fx_rates" ALTER COLUMN "rate" TYPE DECIMAL(24,14);
