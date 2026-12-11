-- Retry Workday seeds with site-name variants.
delete from board_discovery where company_key like 'workday:%' and result = 'none';
