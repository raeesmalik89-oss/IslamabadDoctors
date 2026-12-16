-- Islamabad reference data. Codes are what patients type and what the UI shows.
-- Extend freely; codes are referenced by the API (?sector=F-8) so keep them stable.

INSERT INTO sectors (code, name, zone, sort_order) VALUES
  ('E-7',  'E-7',  'E', 10), ('E-11', 'E-11', 'E', 11),
  ('F-5',  'F-5',  'F', 20), ('F-6',  'F-6',  'F', 21), ('F-7',  'F-7',  'F', 22),
  ('F-8',  'F-8',  'F', 23), ('F-10', 'F-10', 'F', 24), ('F-11', 'F-11', 'F', 25),
  ('G-5',  'G-5',  'G', 30), ('G-6',  'G-6',  'G', 31), ('G-7',  'G-7',  'G', 32),
  ('G-8',  'G-8',  'G', 33), ('G-9',  'G-9',  'G', 34), ('G-10', 'G-10', 'G', 35),
  ('G-11', 'G-11', 'G', 36), ('G-13', 'G-13', 'G', 37), ('G-14', 'G-14', 'G', 38),
  ('G-15', 'G-15', 'G', 39),
  ('H-8',  'H-8',  'H', 40), ('H-9',  'H-9',  'H', 41), ('H-11', 'H-11', 'H', 42),
  ('H-13', 'H-13', 'H', 43),
  ('I-8',  'I-8',  'I', 50), ('I-9',  'I-9',  'I', 51), ('I-10', 'I-10', 'I', 52),
  ('I-11', 'I-11', 'I', 53), ('I-14', 'I-14', 'I', 54), ('I-16', 'I-16', 'I', 55),
  ('D-12', 'D-12', 'D', 60), ('B-17', 'B-17', 'B', 61),
  ('Blue Area',     'Blue Area (Jinnah Avenue)', 'Commercial',      70),
  ('DHA Phase 1',   'DHA Phase 1',   'Housing Society', 80),
  ('DHA Phase 2',   'DHA Phase 2',   'Housing Society', 81),
  ('Bahria Town',   'Bahria Town',   'Housing Society', 82),
  ('PWD',           'PWD Housing Society', 'Housing Society', 83),
  ('Gulberg Greens','Gulberg Greens','Housing Society', 84),
  ('Bani Gala',     'Bani Gala',     'Suburb', 90),
  ('Chak Shahzad',  'Chak Shahzad',  'Suburb', 91),
  ('Tarlai',        'Tarlai',        'Suburb', 92);

INSERT INTO hospitals (slug, name, short_name, sector_id, is_public) VALUES
  ('shifa',     'Shifa International Hospital',              'Shifa',      (SELECT id FROM sectors WHERE code = 'H-8'),       false),
  ('pims',      'Pakistan Institute of Medical Sciences',    'PIMS',       (SELECT id FROM sectors WHERE code = 'G-8'),       true),
  ('maroof',    'Maroof International Hospital',             'Maroof',     (SELECT id FROM sectors WHERE code = 'F-10'),      false),
  ('ali-medical','Ali Medical Centre',                       'Ali Medical',(SELECT id FROM sectors WHERE code = 'F-8'),       false),
  ('kulsum',    'Kulsum International Hospital',             'Kulsum',     (SELECT id FROM sectors WHERE code = 'Blue Area'), false),
  ('polyclinic','Federal Government Polyclinic Hospital',    'Polyclinic', (SELECT id FROM sectors WHERE code = 'G-6'),       true),
  ('cda',       'CDA Hospital',                              'CDA',        (SELECT id FROM sectors WHERE code = 'G-6'),       true);

INSERT INTO specialties (slug, name, name_ur) VALUES
  ('general-physician',  'General Physician',   'جنرل فزیشن'),
  ('cardiologist',       'Cardiologist',        'ماہر امراض قلب'),
  ('gynecologist',       'Gynecologist',        'ماہر امراض نسواں'),
  ('pediatrician',       'Pediatrician',        'ماہر امراض اطفال'),
  ('dermatologist',      'Dermatologist',       'ماہر امراض جلد'),
  ('neurologist',        'Neurologist',         'ماہر امراض اعصاب'),
  ('neurosurgeon',       'Neurosurgeon',        NULL),
  ('rheumatologist',     'Rheumatologist',      NULL),
  ('ent-specialist',     'ENT Specialist',      'ماہر ناک، کان، گلا'),
  ('eye-specialist',     'Eye Specialist',      'ماہر امراض چشم'),
  ('dentist',            'Dentist',             'دندان ساز'),
  ('orthopedic-surgeon', 'Orthopedic Surgeon',  'ماہر ہڈی و جوڑ'),
  ('psychiatrist',       'Psychiatrist',        'ماہر نفسیات'),
  ('urologist',          'Urologist',           'ماہر امراض گردہ و مثانہ'),
  ('gastroenterologist', 'Gastroenterologist',  'ماہر امراض معدہ و جگر'),
  ('pulmonologist',      'Pulmonologist',       'ماہر امراض سینہ'),
  ('endocrinologist',    'Endocrinologist',     NULL),
  ('nephrologist',       'Nephrologist',        NULL),
  ('oncologist',         'Oncologist',          NULL),
  ('general-surgeon',    'General Surgeon',     NULL),
  ('physiotherapist',    'Physiotherapist',     NULL),
  ('nutritionist',       'Nutritionist',        NULL);
