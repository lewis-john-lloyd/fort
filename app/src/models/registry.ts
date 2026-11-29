/**
 * Picks a model for a role and builds it (decision 20). Callers ask for a role; which model fills it comes
 * from the owner's settings or, failing that, the role's default, which the eval chose.
 */
import { type ModelManifest, type ModelRole, validateManifest, verifyModelBytes } from "./manifest.ts";
import type { Adapter, InferenceBackend, RoleInterfaces } from "./roles.ts";

export type FetchModel = (manifest: ModelManifest) => Promise<Uint8Array>;

export class ModelRegistry {
  private readonly manifests = new Map<string, ModelManifest>();
  private readonly adapters = new Map<string, Adapter>();
  private readonly defaults = new Map<ModelRole, string>();

  addAdapter(adapter: Adapter): void {
    if (this.adapters.has(adapter.family)) throw new Error(`adapter for ${adapter.family} already added`);
    this.adapters.set(adapter.family, adapter);
  }

  /** Add a manifest, refusing it unless it is valid and an adapter of the same role accepts it. */
  addManifest(manifest: ModelManifest, options: { isDefault?: boolean } = {}): void {
    const errors = validateManifest(manifest);
    const adapter = this.adapters.get(manifest.family);
    if (!adapter) errors.push(`no adapter for family ${manifest.family}`);
    else if (adapter.role !== manifest.role) errors.push(`${manifest.family} serves ${adapter.role}, not ${manifest.role}`);
    else errors.push(...adapter.validateOptions(manifest));
    if (this.manifests.has(manifest.id)) errors.push(`duplicate id ${manifest.id}`);
    if (errors.length) throw new Error(`${manifest.id}: ${errors.join("; ")}`);
    this.manifests.set(manifest.id, manifest);
    if (options.isDefault || !this.defaults.has(manifest.role)) this.defaults.set(manifest.role, manifest.id);
  }

  candidates(role: ModelRole): ModelManifest[] {
    return [...this.manifests.values()].filter((m) => m.role === role);
  }

  /** The manifest for a role: the chosen id if given, else the role's default. */
  select(role: ModelRole, id?: string): ModelManifest {
    const pick = id ?? this.defaults.get(role);
    const manifest = pick === undefined ? undefined : this.manifests.get(pick);
    if (!manifest) throw new Error(`no model ${pick ?? "registered"} for ${role}`);
    if (manifest.role !== role) throw new Error(`${manifest.id} is a ${manifest.role}, not a ${role}`);
    return manifest;
  }

  /** Fetch the file, check its hash, open a session and wrap it in the role's interface. */
  async load<R extends ModelRole>(
    role: R,
    backend: InferenceBackend,
    fetchModel: FetchModel,
    id?: string,
  ): Promise<RoleInterfaces[R]> {
    const manifest = this.select(role, id);
    const adapter = this.adapters.get(manifest.family) as Adapter<R>;
    const bytes = await fetchModel(manifest);
    await verifyModelBytes(bytes, manifest);
    const session = await backend.createSession(bytes, manifest);
    return adapter.create(session, manifest);
  }
}
