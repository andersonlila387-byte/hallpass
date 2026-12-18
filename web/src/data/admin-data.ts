// Shapes of the admin screens' data. Everything shown comes from the server.
export type Status = 'active' | 'unverified' | 'suspended';
export interface Lecturer { id: string; name: string; email: string; institution: string; exams: number; students: number; joined: string; status: Status; lastSeen: string }
export interface AdminExam { id: string; code: string; title: string; owner: string; ownerEmail: string; state: 'draft' | 'live' | 'scheduled' | 'ended'; students: number; flags: number; date: string; ai: boolean; takenDown: string | null }
export interface Report { id: string; kind: string; contact: string; about: string; detail: string; status: 'open' | 'resolved'; resolution: string; resolvedBy: string | null; createdAt: string }
