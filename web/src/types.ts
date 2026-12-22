/** What /v1/auth/methods says this server offers. */
export interface Methods {
  oidc?: boolean;
  password?: boolean;
  signup?: string;
  /** False when the operator turned the product page off: a signed-out visitor goes straight to the sign-in. */
  landing?: boolean;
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
  /** Whether everyone in it must have a second factor; absent on a server that does not say. */
  requireSecondFactor?: boolean;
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
  /** Whether the projects file's reader, writer and maintainer tokens still open this project. Absent on an older server. */
  fileCredentials?: boolean;
}

export interface Check {
  key: string;
  target: string;
  /** The inventory scope the check was made for, on a report from a newer CLI. */
  scope?: string;
  status: 'present' | 'absent' | 'unknown';
  evidence: {file: string; line: number}[];
}

export interface Report {
  checks: Check[];
  findings: {rule: string; target?: string; key?: string}[];
}

/** A person in an organization or a workspace, as the members routes list them. */
export interface Member {
  userId: string;
  name: string | null;
  email: string | null;
  role: string;
  /** Whether the person has a second factor. Only administrators are told. */
  hasFactor?: boolean;
}

/** One invitation of an organization. The code and link exist only in the answer to making it. */
export interface Invitation {
  id: string;
  role: string;
  maxUses: number;
  uses: number;
  status: 'open' | 'used' | 'expired' | 'revoked';
  expiresAt: string;
  createdAt: string;
  createdByName?: string | null;
  workspaceId?: string | null;
  workspaceRole?: string | null;
  link?: string;
}

/** One line of the ledger: who did what to what, when and from where. */
export interface ActivityItem {
  id: string;
  occurredAt: string;
  actor: {kind: string; label: string};
  action: string;
  subject: {kind: string; id?: string; label?: string | null};
  address?: string | null;
  detail?: unknown;
}

/** A project as GET /v1/projects/{id} describes it for the person asking. */
export interface ProjectRecord extends Project {
  role: string;
  organizationId: string;
  workspaceId: string;
}

export interface Scan {
  id: string;
  revision: string;
  receivedAt: string;
}

/** An access key as the key routes list it. The key itself exists only in the answer to making it. */
export interface AccessKey {
  id: string;
  hint: string;
  name: string;
  kind: 'personal' | 'service';
  project: string | null;
  permissions: string[];
  state: 'active' | 'expired' | 'revoked';
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  key?: string;
}

/** One reading of a target in one source: the scan's own check, the newest inventory of its scope, or what the vault holds. */
export interface CellSource {
  source: 'scan' | 'inventory' | 'stored';
  status: 'present' | 'missing' | 'unknown';
  reason?: string;
  observedAt?: string;
}

/** One target in one environment, with what each source said when they are both known. */
export interface CellTarget {
  target: string;
  status: 'present' | 'missing' | 'unknown';
  reason?: string;
  observedAt?: string;
  /** The name the target really reads, when it is not the variable's own. */
  checkedAs?: string;
  sources: CellSource[];
  disagree: boolean;
}

export interface VariableCell {
  status: 'present' | 'missing' | 'unknown';
  summary: string;
  targets: CellTarget[];
  disagree: boolean;
}

/** A name against the environments, as GET /v1/projects/{id}/variables answers. A null cell is an environment nothing tracks the name in. */
export interface VariableRow {
  key: string;
  declared: boolean;
  state: 'present' | 'missing' | 'unknown' | 'untracked';
  differs: boolean;
  attention: boolean;
  cells: Record<string, VariableCell | null>;
  findings: {rule: string; target?: string}[];
  referenceCount: number;
  references: {file: string; line: number; column?: number}[];
}

export interface VariablesView {
  scan: {id: string; receivedAt: string; revision: string} | null;
  environments: string[];
  olderCli: boolean;
  total: number;
  items: VariableRow[];
}

/** One project with a name that matches, from GET /v1/find. */
export interface FindItem {
  project: {id: string; name: string; organizationId: string; workspaceId: string};
  /** Null when only the vault holds a matching name and no report has been published. */
  scan: {id: string; receivedAt: string} | null;
  environments: string[];
  matches: {key: string; state: VariableRow['state']; differs: boolean; cells: Record<string, VariableCell | null>}[];
  moreMatches: number;
}

export interface FindAnswer {
  items: FindItem[];
  truncated: boolean;
}

/** What /v1/me/factors says: whether an authenticator can be set up here, and what the person has. */
export interface FactorStatus {
  available: boolean;
  authenticator: {enabled: boolean; waiting: boolean};
  recovery: {left: number; low: boolean};
  /** Passkeys the person keeps, oldest first; absent on a server that has none to offer. */
  passkeys?: Passkey[];
  passkeyLimit?: number;
}

/** One passkey as the dashboard may show it: a name and dates, never a key. */
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: string;
  backedUp: boolean;
}

/** One environment of the vault, as the environments route lists it: names and counts, never a value. */
export interface StoredEnvironment {
  slug: string;
  name: string;
  position: number;
  revision: number;
  updatedAt: string;
  updatedBy: string | null;
  targets: string[];
  keys: number;
}
