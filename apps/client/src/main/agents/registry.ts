import type { AgentCommand, AgentStatus, BridgeInfo, ModelChoice, PrimaryAgent, SubagentType } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import type { AgentAdapter, AgentEnvironment } from './adapter';

export interface CheckoutOffer {
  models: ModelChoice[];
  primaryAgents: PrimaryAgent[];
  commands: AgentCommand[];
}

export interface DetectContext {
  bridge: BridgeInfo;
  local: boolean;
  report(status: Omit<AgentStatus, 'checking'>): void;
}

export interface Agent {
  readonly name: string;
  readonly command?: string;
  readonly adapter: AgentAdapter;
  detect(call: BridgeCall, context: DetectContext): Promise<Omit<AgentStatus, 'checking'>>;
  probeCheckout(call: BridgeCall, directory: string, environment: AgentEnvironment): Promise<CheckoutOffer>;
  listSubagentTypes?(call: BridgeCall, directory: string, environment: AgentEnvironment): Promise<SubagentType[]>;
  /** The text a skill tool call of the conversation loaded, for an agent whose call doesn't say it: null when it loaded none. */
  readSkill?(call: BridgeCall, conversationId: string, toolCallId: string): Promise<string | null>;
}

export class Agents {
  private readonly byName: ReadonlyMap<string, Agent>;

  constructor(agents: readonly Agent[]) {
    if (agents.length === 0) throw new Error('Loom needs an agent to run Sessions on');
    this.byName = new Map(agents.map((agent) => [agent.name, agent]));
    if (this.byName.size !== agents.length) throw new Error('two agents have the same name');
  }

  find(name: string): Agent | undefined {
    return this.byName.get(name);
  }

  get(name: string): Agent {
    const agent = this.find(name);
    if (!agent) throw new Error(`Loom can't run ${name}.`);
    return agent;
  }

  all(): Agent[] {
    return [...this.byName.values()];
  }
}
