-- Existing location names are not reliable evidence of an office address.
ALTER TABLE organizations ADD COLUMN office_address TEXT CHECK(office_address IS NULL OR length(trim(office_address)) BETWEEN 1 AND 255);
