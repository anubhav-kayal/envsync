/** What /v1/auth/methods says this server offers. */
export interface Methods {
  oidc?: boolean;
  password?: boolean;
  signup?: string;
}

export interface Identity {
  id: string;
  issuer: string;
  createdAt: string;
}

/** The signed-in person, from /v1/me. */
export interface Me {
  id: string;
  name: string | null;
  email: string | null;
  emailVerified: boolean;
  signInEmail: string | null;
  hasPassword: boolean;
  identities: Identity[];
}

export interface SessionItem {
  id: string;
  current: boolean;
  label: string | null;
  address: string | null;
  createdAt: string;
  seenAt: string;
}

export interface Organization {
  id: string;
  address: string;
  name: string;
  role: string;
}

export interface Workspace {
  id: string;
  name: string;
  description: string;
  role: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  restricted: boolean;
}

export interface Check {
  key: string;
  target: string;
  status: 'present' | 'absent' | 'unknown';
  evidence: {file: string; line: number}[];
}

export interface Report {
  checks: Check[];
  findings: {rule: string; target?: string; key?: string}[];
}
