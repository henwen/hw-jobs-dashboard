-- These Workday seeds were rate-limited (HTTP 429) on Dec 11; let discovery try them again.
delete from board_discovery where company_key like 'workday:%' and result = 'none'
  and (company_key like '%humana%' or company_key like '%intel%' or company_key like '%accenture%' or company_key like '%ea.wd1%');
