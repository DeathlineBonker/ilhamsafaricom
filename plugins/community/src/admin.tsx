import type { PluginAdminExports } from "emdash";
import { useCallback, useEffect, useState } from "react";
import {
  EMAIL_INVITE_ROUTE,
  INVITE_CREATE_ROUTE,
  INVITE_REVOKE_ROUTE,
  MEMBERS_LIST_ROUTE,
  MEMBER_SET_TIER_ROUTE,
  OVERRIDE_GRANT_ROUTE,
  OVERRIDE_REVOKE_ROUTE,
  SETTINGS_UPDATE_ROUTE,
  SUMMARY_ROUTE,
  TAB_UPDATE_ROUTE,
  TIER_UPSERT_ROUTE,
} from "./constants";
import type {
  CommunitySettings,
  InviteRecord,
  MemberListItem,
  OverrideRecord,
  TabRecord,
  TierRecord,
} from "./rules";

const BASE = "/_emdash/api/plugins/community";
const HEADERS = { "Content-Type": "application/json", "X-EmDash-Request": "1" };

async function call<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`${BASE}/${route}`, {
    credentials: "same-origin",
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body ?? {}),
  });
  const doc = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: T;
    error?: { message?: string };
  } | null;
  if (!response.ok || !doc?.success) {
    throw new Error(doc?.error?.message || `Request gagal (${response.status})`);
  }
  return doc.data as T;
}

interface Summary {
  settings: CommunitySettings;
  memberCount: number;
  tiers: TierRecord[];
  tabs: TabRecord[];
  invites: InviteRecord[];
  overrides: OverrideRecord[];
}

const css = `
.cm-root{
  --cm-bg: var(--color-kumo-base);
  --cm-surface: var(--color-kumo-elevated);
  --cm-hover: var(--color-kumo-fill-hover);
  --cm-border: var(--color-kumo-hairline);
  --cm-text: var(--text-color-kumo-default);
  --cm-muted: var(--text-color-kumo-subtle);
  --cm-brand: var(--color-kumo-brand, #c4714a);
  --cm-red: #e05252;
  font-family: inherit; color: var(--cm-text); background: var(--cm-bg);
  padding: 24px; max-width: 1080px; margin: 0 auto; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 20px;
}
.cm-root h1{font-size: 20px; margin: 0;}
.cm-root h2{font-size: 15px; margin: 0 0 12px;}
.cm-card{background: var(--cm-surface); border: 1px solid var(--cm-border); border-radius: 10px; padding: 18px;}
.cm-row{display: flex; flex-wrap: wrap; gap: 10px; align-items: end;}
.cm-field{display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--cm-muted);}
.cm-field input,.cm-field select,.cm-field textarea{
  background: var(--cm-bg); color: var(--cm-text); border: 1px solid var(--cm-border);
  border-radius: 6px; padding: 7px 9px; font-size: 13.5px; font-family: inherit;
}
.cm-btn{
  background: var(--cm-brand); color: #fff; border: 0; border-radius: 6px;
  padding: 8px 14px; font-size: 13.5px; cursor: pointer; font-family: inherit;
}
.cm-btn[disabled]{opacity: .55; cursor: default;}
.cm-btn-ghost{background: transparent; color: var(--cm-text); border: 1px solid var(--cm-border);}
.cm-btn-danger{background: transparent; color: var(--cm-red); border: 1px solid var(--cm-border);}
.cm-table{width: 100%; border-collapse: collapse; font-size: 13.5px;}
.cm-table th{text-align: left; color: var(--cm-muted); font-weight: 600; padding: 6px 8px; border-bottom: 1px solid var(--cm-border);}
.cm-table td{padding: 7px 8px; border-bottom: 1px solid var(--cm-border); vertical-align: middle;}
.cm-muted{color: var(--cm-muted); font-size: 13px;}
.cm-error{color: var(--cm-red); font-size: 13.5px;}
.cm-ok{font-size: 13.5px;}
.cm-mono{font-family: ui-monospace, monospace; font-size: 12.5px; word-break: break-all;}
`;

function Section(props: { title: string; children: React.ReactNode }) {
  return (
    <section className="cm-card">
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}

function CommunityAdminPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [members, setMembers] = useState<MemberListItem[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [nextSummary, nextMembers] = await Promise.all([
      call<Summary>(SUMMARY_ROUTE, {}),
      call<{ members: MemberListItem[] }>(MEMBERS_LIST_ROUTE, {}),
    ]);
    setSummary(nextSummary);
    setMembers(nextMembers.members);
  }, []);

  useEffect(() => {
    reload().catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [reload]);

  const act = useCallback(
    async (fn: () => Promise<string | void>) => {
      setBusy(true);
      setError("");
      setNotice("");
      try {
        const message = await fn();
        await reload();
        if (message) setNotice(message);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  if (!summary) {
    return (
      <div className="cm-root">
        <style>{css}</style>
        <h1>Community</h1>
        {error ? <p className="cm-error">{error}</p> : <p className="cm-muted">Memuat…</p>}
      </div>
    );
  }

  return (
    <div className="cm-root">
      <style>{css}</style>
      <h1>Community</h1>
      {error && <p className="cm-error">{error}</p>}
      {notice && <p className="cm-ok">{notice}</p>}
      <OverviewSection summary={summary} busy={busy} act={act} />
      <TierSection summary={summary} busy={busy} act={act} />
      <TabSection summary={summary} busy={busy} act={act} />
      <MemberSection summary={summary} members={members} busy={busy} act={act} />
      <OverrideSection summary={summary} members={members} busy={busy} act={act} />
      <InviteSection summary={summary} busy={busy} act={act} />
    </div>
  );
}

type Act = (fn: () => Promise<string | void>) => Promise<void>;

function OverviewSection(props: { summary: Summary; busy: boolean; act: Act }) {
  const { settings, memberCount } = props.summary;
  const [name, setName] = useState(settings.communityName);
  const [description, setDescription] = useState(settings.communityDescription);
  useEffect(() => {
    setName(settings.communityName);
    setDescription(settings.communityDescription);
  }, [settings.communityName, settings.communityDescription]);

  return (
    <Section title="Ringkasan">
      <p className="cm-muted">Member aktif: {memberCount}</p>
      <div className="cm-row" style={{ marginBottom: 12 }}>
        <span className="cm-muted">Visibility:</span>
        {(["public", "private"] as const).map((visibility) => (
          <button
            key={visibility}
            type="button"
            className={settings.visibility === visibility ? "cm-btn" : "cm-btn cm-btn-ghost"}
            disabled={props.busy || settings.visibility === visibility}
            onClick={() =>
              props.act(async () => {
                await call(SETTINGS_UPDATE_ROUTE, { visibility });
                return `Visibility diubah ke ${visibility}.`;
              })
            }
          >
            {visibility === "public" ? "Public" : "Private"}
          </button>
        ))}
        <span className="cm-muted">
          {settings.visibility === "public"
            ? "Siapa pun bisa membaca about dan feed."
            : "Orang luar hanya melihat nama dan jumlah member."}
        </span>
      </div>
      <div className="cm-row">
        <label className="cm-field">
          Nama komunitas
          <input value={name} onChange={(e) => setName(e.target.value)} size={28} />
        </label>
        <label className="cm-field" style={{ flex: 1, minWidth: 240 }}>
          Deskripsi
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button
          type="button"
          className="cm-btn"
          disabled={props.busy}
          onClick={() =>
            props.act(async () => {
              await call(SETTINGS_UPDATE_ROUTE, {
                communityName: name,
                communityDescription: description,
              });
              return "Pengaturan tersimpan.";
            })
          }
        >
          Simpan
        </button>
      </div>
    </Section>
  );
}

function TierSection(props: { summary: Summary; busy: boolean; act: Act }) {
  const empty = { id: "", name: "", rank: 0, description: "", priceLabel: "", isDefault: false, active: true };
  const [form, setForm] = useState(empty);
  return (
    <Section title="Tier">
      <table className="cm-table">
        <thead>
          <tr>
            <th>Nama</th><th>Rank</th><th>Label harga</th><th>Default</th><th>Aktif</th><th></th>
          </tr>
        </thead>
        <tbody>
          {props.summary.tiers.map((tier) => (
            <tr key={tier.id}>
              <td>{tier.name}</td>
              <td>{tier.rank}</td>
              <td>{tier.priceLabel || "—"}</td>
              <td>{tier.isDefault ? "Ya" : "—"}</td>
              <td>{tier.active ? "Ya" : "Tidak"}</td>
              <td>
                <button
                  type="button"
                  className="cm-btn cm-btn-ghost"
                  onClick={() =>
                    setForm({
                      id: tier.id, name: tier.name, rank: tier.rank,
                      description: tier.description, priceLabel: tier.priceLabel,
                      isDefault: tier.isDefault, active: tier.active,
                    })
                  }
                >
                  Edit
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="cm-row" style={{ marginTop: 14 }}>
        <label className="cm-field">
          Nama tier
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="cm-field">
          Rank
          <input
            type="number" min={0} value={form.rank}
            onChange={(e) => setForm({ ...form, rank: Number(e.target.value) })}
            style={{ width: 80 }}
          />
        </label>
        <label className="cm-field">
          Label harga
          <input
            value={form.priceLabel}
            onChange={(e) => setForm({ ...form, priceLabel: e.target.value })}
            placeholder="mis. Gratis / Rp99rb/bln"
          />
        </label>
        <label className="cm-field">
          Deskripsi
          <input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            size={30}
          />
        </label>
        <label className="cm-field">
          Default
          <input
            type="checkbox" checked={form.isDefault}
            onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
          />
        </label>
        <label className="cm-field">
          Aktif
          <input
            type="checkbox" checked={form.active}
            onChange={(e) => setForm({ ...form, active: e.target.checked })}
          />
        </label>
        <button
          type="button"
          className="cm-btn"
          disabled={props.busy || !form.name.trim()}
          onClick={() =>
            props.act(async () => {
              await call(TIER_UPSERT_ROUTE, { ...form, id: form.id || undefined });
              setForm(empty);
              return "Tier tersimpan.";
            })
          }
        >
          {form.id ? "Simpan tier" : "Tambah tier"}
        </button>
        {form.id && (
          <button type="button" className="cm-btn cm-btn-ghost" onClick={() => setForm(empty)}>
            Batal
          </button>
        )}
      </div>
    </Section>
  );
}

function TabSection(props: { summary: Summary; busy: boolean; act: Act }) {
  return (
    <Section title="Tab">
      <table className="cm-table">
        <thead>
          <tr><th>Tab</th><th>Label</th><th>Urutan</th><th>Min rank tier</th><th>Aktif</th><th></th></tr>
        </thead>
        <tbody>
          {props.summary.tabs.map((tab) => (
            <TabRow key={tab.id} tab={tab} busy={props.busy} act={props.act} />
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function TabRow(props: { tab: TabRecord; busy: boolean; act: Act }) {
  const [label, setLabel] = useState(props.tab.label);
  const [sortOrder, setSortOrder] = useState(props.tab.sortOrder);
  const [minTierRank, setMinTierRank] = useState(props.tab.minTierRank);
  const [enabled, setEnabled] = useState(props.tab.enabled);
  return (
    <tr>
      <td className="cm-mono">{props.tab.slug}</td>
      <td><input value={label} onChange={(e) => setLabel(e.target.value)} size={16} /></td>
      <td>
        <input type="number" min={0} value={sortOrder} style={{ width: 64 }}
          onChange={(e) => setSortOrder(Number(e.target.value))} />
      </td>
      <td>
        <input type="number" min={0} value={minTierRank} style={{ width: 64 }}
          onChange={(e) => setMinTierRank(Number(e.target.value))} />
      </td>
      <td>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </td>
      <td>
        <button
          type="button" className="cm-btn cm-btn-ghost" disabled={props.busy}
          onClick={() =>
            props.act(async () => {
              await call(TAB_UPDATE_ROUTE, { id: props.tab.id, label, sortOrder, minTierRank, enabled });
              return `Tab ${props.tab.slug} tersimpan.`;
            })
          }
        >
          Simpan
        </button>
      </td>
    </tr>
  );
}

function MemberSection(props: {
  summary: Summary;
  members: MemberListItem[];
  busy: boolean;
  act: Act;
}) {
  return (
    <Section title="Member">
      {props.members.length === 0 ? (
        <p className="cm-muted">Belum ada member. Membership dibuat saat user pertama kali membuka komunitas.</p>
      ) : (
        <table className="cm-table">
          <thead>
            <tr>
              <th>Nama</th><th>Email</th><th>Role</th><th>Tier</th><th>Level</th>
              <th>Status</th><th>Ubah tier</th>
            </tr>
          </thead>
          <tbody>
            {props.members.map((member) => (
              <tr key={member.userId}>
                <td>{member.name || "—"}</td>
                <td>{member.email}</td>
                <td>{member.role}</td>
                <td>{member.tierName || member.tierId}</td>
                <td>{member.level}</td>
                <td>{member.status}</td>
                <td>
                  <select
                    value={member.tierId}
                    disabled={props.busy}
                    onChange={(e) =>
                      props.act(async () => {
                        await call(MEMBER_SET_TIER_ROUTE, {
                          userId: member.userId,
                          tierId: e.target.value,
                        });
                        return `Tier ${member.email} diubah.`;
                      })
                    }
                  >
                    {props.summary.tiers.map((tier) => (
                      <option key={tier.id} value={tier.id}>{tier.name}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

function OverrideSection(props: {
  summary: Summary;
  members: MemberListItem[];
  busy: boolean;
  act: Act;
}) {
  const [userId, setUserId] = useState("");
  const [targetType, setTargetType] = useState("tab");
  const [targetId, setTargetId] = useState("");
  const memberLabel = (id: string) =>
    props.members.find((member) => member.userId === id)?.email ?? id;
  return (
    <Section title="Override akses per member">
      <p className="cm-muted">
        Pengecualian untuk satu member ke tab/course/event tertentu di luar tier-nya.
      </p>
      {props.summary.overrides.length > 0 && (
        <table className="cm-table">
          <thead><tr><th>Member</th><th>Target</th><th></th></tr></thead>
          <tbody>
            {props.summary.overrides.map((override) => (
              <tr key={override.id}>
                <td>{memberLabel(override.userId)}</td>
                <td className="cm-mono">{override.targetType}:{override.targetId}</td>
                <td>
                  <button
                    type="button" className="cm-btn cm-btn-danger" disabled={props.busy}
                    onClick={() =>
                      props.act(async () => {
                        await call(OVERRIDE_REVOKE_ROUTE, { id: override.id });
                        return "Override dicabut.";
                      })
                    }
                  >
                    Cabut
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="cm-row" style={{ marginTop: 14 }}>
        <label className="cm-field">
          Member
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Pilih member…</option>
            {props.members.map((member) => (
              <option key={member.userId} value={member.userId}>{member.email}</option>
            ))}
          </select>
        </label>
        <label className="cm-field">
          Jenis target
          <select value={targetType} onChange={(e) => setTargetType(e.target.value)}>
            <option value="tab">Tab</option>
            <option value="course">Course</option>
            <option value="event">Event</option>
          </select>
        </label>
        <label className="cm-field">
          ID target
          <input value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="mis. classroom" />
        </label>
        <button
          type="button" className="cm-btn" disabled={props.busy || !userId || !targetId.trim()}
          onClick={() =>
            props.act(async () => {
              await call(OVERRIDE_GRANT_ROUTE, { userId, targetType, targetId: targetId.trim() });
              setTargetId("");
              return "Override diberikan.";
            })
          }
        >
          Beri override
        </button>
      </div>
    </Section>
  );
}

function InviteSection(props: { summary: Summary; busy: boolean; act: Act }) {
  const tiers = props.summary.tiers;
  const [tierId, setTierId] = useState(tiers[0]?.id ?? "");
  const [maxUses, setMaxUses] = useState("");
  const [email, setEmail] = useState("");
  const [emailTierId, setEmailTierId] = useState(tiers[0]?.id ?? "");
  const [lastLink, setLastLink] = useState("");
  const inviteUrl = (code: string) => `${window.location.origin}/daftar?invite=${code}`;

  return (
    <Section title="Undangan">
      <p className="cm-muted">
        Link undangan memberi tier komunitas, bukan role CMS. Undangan email terikat ke satu
        alamat dan hanya bisa dipakai sekali.
      </p>
      <div className="cm-row">
        <label className="cm-field">
          Tier link
          <select value={tierId} onChange={(e) => setTierId(e.target.value)}>
            {tiers.map((tier) => (
              <option key={tier.id} value={tier.id}>{tier.name}</option>
            ))}
          </select>
        </label>
        <label className="cm-field">
          Maks pemakaian (kosong = bebas)
          <input type="number" min={1} value={maxUses} style={{ width: 110 }}
            onChange={(e) => setMaxUses(e.target.value)} />
        </label>
        <button
          type="button" className="cm-btn" disabled={props.busy || !tierId}
          onClick={() =>
            props.act(async () => {
              const result = await call<{ invite: InviteRecord }>(INVITE_CREATE_ROUTE, {
                tierId,
                maxUses: maxUses ? Number(maxUses) : null,
              });
              setLastLink(inviteUrl(result.invite.code));
              return "Link undangan dibuat.";
            })
          }
        >
          Buat link undangan
        </button>
      </div>
      <div className="cm-row" style={{ marginTop: 14 }}>
        <label className="cm-field">
          Email undangan
          <input type="email" value={email} size={30} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="cm-field">
          Tier
          <select value={emailTierId} onChange={(e) => setEmailTierId(e.target.value)}>
            {tiers.map((tier) => (
              <option key={tier.id} value={tier.id}>{tier.name}</option>
            ))}
          </select>
        </label>
        <button
          type="button" className="cm-btn" disabled={props.busy || !email.trim() || !emailTierId}
          onClick={() =>
            props.act(async () => {
              const result = await call<{ sent: boolean; error?: string; joinUrl: string }>(
                EMAIL_INVITE_ROUTE,
                { email: email.trim(), tierId: emailTierId },
              );
              setLastLink(result.joinUrl);
              setEmail("");
              return result.sent
                ? "Email undangan terkirim."
                : `Undangan dibuat, email belum terkirim: ${result.error ?? ""}`;
            })
          }
        >
          Kirim undangan email
        </button>
      </div>
      {lastLink && (
        <p className="cm-mono" style={{ marginTop: 12 }}>
          {lastLink}{" "}
          <button
            type="button" className="cm-btn cm-btn-ghost"
            onClick={() => navigator.clipboard?.writeText(lastLink)}
          >
            Salin
          </button>
        </p>
      )}
      {props.summary.invites.length > 0 && (
        <table className="cm-table" style={{ marginTop: 14 }}>
          <thead>
            <tr><th>Kode</th><th>Tier</th><th>Email</th><th>Terpakai</th><th>Aktif</th><th></th></tr>
          </thead>
          <tbody>
            {props.summary.invites.map((invite) => (
              <tr key={invite.id}>
                <td className="cm-mono">{invite.code}</td>
                <td>{tiers.find((tier) => tier.id === invite.tierId)?.name ?? invite.tierId}</td>
                <td>{invite.email ?? "—"}</td>
                <td>{invite.usedCount}{invite.maxUses !== null ? ` / ${invite.maxUses}` : ""}</td>
                <td>{invite.active ? "Ya" : "Tidak"}</td>
                <td>
                  {invite.active && (
                    <button
                      type="button" className="cm-btn cm-btn-danger" disabled={props.busy}
                      onClick={() =>
                        props.act(async () => {
                          await call(INVITE_REVOKE_ROUTE, { id: invite.id });
                          return "Undangan dicabut.";
                        })
                      }
                    >
                      Cabut
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

export const pages: PluginAdminExports["pages"] = {
  "/community": CommunityAdminPage,
};
