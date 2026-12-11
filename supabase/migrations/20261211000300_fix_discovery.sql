-- Autodesk's careers page links to a customer's Ashby board (MaintainX); discovery now checks that a slug matches the company.
delete from company_boards where name = 'Autodesk' and ats = 'ashby' and org = 'maintainx';
delete from board_discovery where company_key = 'autodesk';
