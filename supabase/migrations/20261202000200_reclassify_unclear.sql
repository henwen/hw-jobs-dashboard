-- The classifier now knows where a posting was listed (designengineer.io only lists digital roles); retry the unclear ones.
update postings set work_domain = null, work_domain_reason = null where work_domain = 'unclear';
