// Departments offered in the exam form. Lecturers can add their own on the Create exam page.
export const departments = [
  'Accounting',
  'Agricultural Science',
  'Architecture',
  'Biochemistry',
  'Biology',
  'Business Administration',
  'Chemistry',
  'Civil Engineering',
  'Computer Science',
  'Economics',
  'Electrical Engineering',
  'English',
  'Law',
  'Mass Communication',
  'Mathematics',
  'Mechanical Engineering',
  'Microbiology',
  'Nursing',
  'Physics',
  'Political Science',
  'Statistics',
];

export const levels = ['100', '200', '300', '400', '500'];

// Stand-in until the admin side manages faculties and departments.
export const faculties: Record<string, string[]> = {
  Agriculture: ['Agricultural Science'],
  Arts: ['English'],
  Engineering: ['Civil Engineering', 'Electrical Engineering', 'Mechanical Engineering'],
  'Environmental Sciences': ['Architecture'],
  'Health Sciences': ['Nursing'],
  Law: ['Law'],
  Science: ['Biochemistry', 'Biology', 'Chemistry', 'Computer Science', 'Mathematics', 'Microbiology', 'Physics', 'Statistics'],
  'Social and Management Sciences': ['Accounting', 'Business Administration', 'Economics', 'Mass Communication', 'Political Science'],
};

export const facultyOf = (department: string) =>
  Object.entries(faculties).find(([, list]) => list.includes(department))?.[0] ?? 'Other';
