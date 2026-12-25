-- A row is identified by its position in the whole file. For CSV that is the row number; for a
-- workbook it also encodes the sheet, so the sheet and row are stored for display.
ALTER TABLE import_jobs RENAME COLUMN last_row TO last_position;
ALTER TABLE transactions RENAME COLUMN row_number TO position;
ALTER TABLE import_row_errors RENAME COLUMN row_number TO position;
ALTER TABLE import_row_errors ADD COLUMN sheet text, ADD COLUMN row_number integer;
UPDATE import_row_errors SET row_number = position;
ALTER TABLE import_row_errors ALTER COLUMN row_number SET NOT NULL;
