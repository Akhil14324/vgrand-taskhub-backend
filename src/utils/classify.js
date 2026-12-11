/**
 * Which business and department a task belongs to. Pure rules, unit-tested: the keyword and history based suggestion
 * used without AI, the checking of the AI's answer, and what a stored classification means for a task.
 * Nothing is ever picked on a hunch: with weak or mixed evidence the answer is "Unclassified".
 */

const DEFAULT_DEPARTMENTS = [
  'Administration', 'Human Resources (HR)', 'Finance & Accounts', 'Sales & Marketing', 'IT & Software Development',
  'Operations', 'Production', 'Purchase & Procurement', 'Customer Support', 'Quality Control', 'Logistics', 'Other',
];

// Words that point at one of the usual departments. A trailing * matches any ending ("recruit*": recruiting).
const KEYWORDS = {
  administration: 'admin administrative stationery facility facilities housekeeping reception visitor licence license permit* paperwork office',
  'human resources (hr)': 'hr hiring recruit* interview* candidate* onboard* attendance leave salary salaries payroll appraisal employee* training resignation joining',
  'finance & accounts': 'finance financial invoice* payment* gst tax taxes tds budget* account accounts accounting audit* ledger expense* reimburse* bank loan billing reconcil* cash bookkeeping',
  'sales & marketing': 'sales sale marketing campaign* advert* ads promotion* brochure* lead leads prospect* newsletter instagram facebook branding loyalty pitch',
  'it & software development': 'software website webpage app apps bug bugs server deploy* login database api code coding laptop* computer* network wifi password developer',
  operations: 'operations operational shift shifts roster maintenance repair* electrician plumber plumbing utilities',
  production: 'production manufactur* casting slab batch assembly plant output fabrication',
  'purchase & procurement': 'purchase* procure* procurement vendor* supplier* quotation* order orders material materials cement steel buy buying',
  'customer support': 'complaint* helpdesk refund* grievance* support ticket',
  'quality control': 'quality qc testing defect* snag snags compliance',
  logistics: 'logistics delivery deliveries deliver transport* dispatch* shipment* shipping truck* lorry vehicle* courier warehouse',
};

const STOP = new Set(('the and for with from this that your you our have has will are was were been into onto about over under then than them they there here what when where which who why how all any can not but its his her their '
  + 'task tasks work send make call get set new old check update prepare complete finish review test today tomorrow week month day please').split(' '));

const normal = (text) => ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, ' ').trim()} `;
const words = (text) => normal(text).trim().split(' ').filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));

const patterns = new Map();
function matcher(keyword) {
  if (!patterns.has(keyword)) {
    const stem = keyword.endsWith('*') ? keyword.slice(0, -1) : keyword;
    patterns.set(keyword, new RegExp(` ${stem.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}${keyword.endsWith('*') ? '[\\p{L}\\p{N}]*' : ''}(?= )`, 'u'));
  }
  return patterns.get(keyword);
}

/** How alike two titles are: shared meaningful words over all of them. */
function similarity(a, b) {
  const x = new Set(words(a));
  const y = new Set(words(b));
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 2 ? shared / (x.size + y.size - shared) : 0;
}

/** Words of a business's name that no other business shares ("Infra" in "VGrand Infra"). */
function ownWords(business, businesses) {
  const others = new Set(businesses.filter((b) => b.id !== business.id).flatMap((b) => words(b.name)));
  return words(business.name).filter((w) => w.length >= 4 && !others.has(w));
}

/** The business a personal task is about, only when exactly one is named. */
function namedBusiness(task, businesses) {
  const text = normal([task.title, task.notes, task.project, (task.labels || []).join(' ')].join(' '));
  const full = businesses.filter((b) => text.includes(normal(b.name)));
  if (full.length === 1) return { business: full[0], reason: `Names ${full[0].name}` };
  if (full.length > 1) return null;
  const partial = businesses.filter((b) => ownWords(b, businesses).some((w) => text.includes(` ${w} `)));
  return partial.length === 1 ? { business: partial[0], reason: `Mentions ${partial[0].name}` } : null;
}

const unclear = (businessId, reason = 'Not clear from the task') => ({ business_id: businessId || null, department_id: null, confidence: null, reason, source: 'rules' });

/**
 * task        { title, notes, project, labels, assignee_id, business_id (fixed for business tasks, else null) }
 * businesses  [{ id, name, departments: [{ id, name, member_ids }] }] — the ones this task may belong to
 * examples    confirmed classifications: [{ title, business_id, department_id }]
 */
function suggestByRules(task, businesses, examples = []) {
  // The closest task a person has already placed: the strongest sign there is.
  let like = null;
  for (const e of examples) {
    if (task.business_id && e.business_id !== task.business_id) continue;
    const score = similarity(task.title, e.title);
    if (score >= 0.5 && (!like || score > like.score)) like = { ...e, score };
  }

  let business = task.business_id ? businesses.find((b) => b.id === task.business_id) : null;
  let why = null;
  if (!task.business_id) {
    const named = namedBusiness(task, businesses);
    if (named) { business = named.business; why = named.reason; } else if (like) business = businesses.find((b) => b.id === like.business_id);
  }
  if (!business) return unclear(null, 'No business is named in the task');

  // A person's earlier choice for the same kind of work outweighs any keyword.
  const remembered = like && business.departments.find((d) => d.id === like.department_id);
  if (remembered) {
    return {
      business_id: business.id,
      department_id: remembered.id,
      confidence: like.score >= 0.75 ? 'high' : 'medium',
      reason: [why, `Like “${String(like.title).slice(0, 80)}”, which was confirmed in ${remembered.name}`].filter(Boolean).join(', ').slice(0, 300),
      source: 'memory',
    };
  }

  const title = normal(task.title);
  const notes = normal(task.notes);
  const context = normal([task.project, (task.labels || []).join(' ')].join(' '));
  const scored = business.departments.map((d) => {
    let score = 0;
    const seen = [];
    const name = normal(d.name.replace(/\(.*?\)/g, ''));
    if (name.trim() !== 'other') {
      if (context.includes(name)) { score += 4; seen.push(`filed under ${d.name}`); } else if (title.includes(name) || notes.includes(name)) { score += 4; seen.push(`names ${d.name}`); }
    }
    for (const k of (KEYWORDS[d.name.toLowerCase()] || '').split(' ').filter(Boolean)) {
      const rx = matcher(k);
      const hit = rx.exec(title) || rx.exec(notes) || rx.exec(context);
      if (!hit) continue;
      score += rx.test(title) ? 2 : 1;
      seen.push(`“${hit[0].trim()}”`);
    }
    // Who it is given to counts only when that person belongs to a single department of this business.
    const homes = business.departments.filter((x) => (x.member_ids || []).includes(task.assignee_id));
    if (homes.length === 1 && homes[0].id === d.id) { score += 3; seen.push('the assignee works in this department'); }
    return { d, score, seen };
  }).sort((a, b) => b.score - a.score);

  const [best, next] = scored;
  const margin = best ? best.score - (next?.score || 0) : 0;
  if (!best || best.score < 3 || margin < 2) return unclear(business.id, why ? `${why}, but the department is not clear` : undefined);
  return {
    business_id: business.id,
    department_id: best.d.id,
    confidence: best.score >= 5 && margin >= 3 ? 'high' : 'medium',
    reason: [why, ...best.seen.slice(0, 3)].filter(Boolean).join(', ').slice(0, 300),
    source: 'rules',
  };
}

/** The AI's answer for one task, accepted only where it names a real department of a business the task may be in. */
function checkAnswer(task, businesses, answer) {
  const fail = (reason) => ({ ...unclear(task.business_id, reason), source: 'ai' });
  if (!answer) return fail('The AI gave no answer');
  const businessId = task.business_id || Number(answer.business_id) || null;
  const business = businesses.find((b) => b.id === businessId);
  if (!business) return fail('Not clear which business');
  const department = business.departments.find((d) => d.id === Number(answer.department_id));
  const confidence = ['high', 'medium'].includes(answer.confidence) ? answer.confidence : null;
  const reason = String(answer.reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!department || !confidence || !reason) return { ...fail(reason || 'Not clear from the task'), business_id: confidence ? business.id : task.business_id || null };
  return { business_id: business.id, department_id: department.id, confidence, reason, source: 'ai' };
}

/**
 * What a stored row means for a task. A business task is in its own business whatever is stored; a department counts
 * only while it exists and belongs to that business.
 */
function placement(todo, row, departments) {
  const businessId = todo.business_id || row?.business_id || null;
  const d = row?.department_id ? departments.get(row.department_id) : null;
  return {
    business_id: businessId,
    department_id: d && !d.archived_at && d.business_id === businessId ? d.id : null,
    confirmed: !!row?.confirmed_at,
  };
}

/** A suggestion still worth showing: nobody has confirmed, and it points at something that still exists and fits. */
function pendingSuggestion(todo, row, departments) {
  if (!row || row.confirmed_at || !row.suggested_department_id) return null;
  const d = departments.get(row.suggested_department_id);
  if (!d || d.archived_at || (todo.business_id && d.business_id !== todo.business_id)) return null;
  return {
    business_id: d.business_id, department_id: d.id, source: row.suggested_source, confidence: row.suggested_confidence, reason: row.suggested_reason,
  };
}

module.exports = { DEFAULT_DEPARTMENTS, words, similarity, namedBusiness, suggestByRules, checkAnswer, placement, pendingSuggestion };
