-- LOCAL TEST DATABASES ONLY. Makes the hospital business and the people the hospital migrations look for, so
-- migrations 111-116 can be tried on a scratch database. Never run this anywhere else.
INSERT INTO businesses (name, type, sector, sort_order) SELECT 'V Grand HealthCare', 'hospital', 'healthcare', 9
 WHERE NOT EXISTS (SELECT 1 FROM businesses WHERE name ILIKE '%health%care%');
INSERT INTO users (name, username, email, password_hash, role, org_level)
SELECT x.n, x.u, x.u || '@example.test', 'x', x.r, x.l
FROM (VALUES ('Akhil', 'akhil', 'user', 3), ('Vamsi Krishna', 'vamsi_krishna', 'user', 4), ('Deepika M', 'deepika_m', 'user', 4),
  ('Ashok', 'ashok', 'user', 5), ('Site Engineer', 'siteeng', 'user', 6), ('Outsider', 'outsider', 'user', 6)) AS x(n, u, r, l)
WHERE NOT EXISTS (SELECT 1 FROM users WHERE LOWER(username) = x.u);
-- kaushal exists already on the seeded database; the others are not members of the hospital business on purpose.
INSERT INTO user_businesses (user_id, business_id)
SELECT u.id, b.id FROM users u, businesses b WHERE b.name ILIKE '%health%care%' AND LOWER(u.username) IN ('ashok', 'siteeng')
  AND NOT EXISTS (SELECT 1 FROM user_businesses x WHERE x.user_id = u.id AND x.business_id = b.id)
;
