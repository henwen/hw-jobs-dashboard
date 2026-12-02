-- "Mechanical Design Engineer" and similar hardware roles matched the design-engineer filters.
-- Reclassify them as 'other' so they drop out of the design-engineering views (rows are kept).
update postings set role_family = 'other', updated_at = now()
where role_family <> 'other'
  and title_raw ~* '\m(mechanical|electrical|hardware|civil|structural|aerospace|cnc|pcb|analog|asic|silicon|chip|rf|hvac|piping|battery|motor|power generation|manufacturing|mechatronics|optical|thermal)\M';
