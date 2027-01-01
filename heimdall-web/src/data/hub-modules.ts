export interface HubModuleMeta {
  id: string;
  name: string;
  tagline: string;
  mcpResource: string;
}

export const AURONFORGE_HUB_MODULES: HubModuleMeta[] = [
  {
    id: 'ultron',
    name: 'Ultron',
    tagline: 'Orquestração de agentes, memória RAG e telemetria operacional',
    mcpResource: '/v1/mcp/ultron',
  },
  {
    id: 'minerva',
    name: 'Minerva',
    tagline: 'Artefatos, templates, projetos e analytics do Hub',
    mcpResource: '/v1/mcp/minerva',
  },
  {
    id: 'jarvis',
    name: 'Jarvis',
    tagline: 'Assistente e automação inteligente do Hub AuronForge',
    mcpResource: '/v1/mcp/jarvis',
  },
  {
    id: 'pandora',
    name: 'Pandora',
    tagline: 'Exploração, descoberta e experimentação do Hub AuronForge',
    mcpResource: '/v1/mcp/pandora',
  },
  {
    id: 'alexandria',
    name: 'Alexandria',
    tagline: 'Base de conhecimento, playbooks e FAQs corporativas',
    mcpResource: '/v1/mcp/alexandria',
  },
  {
    id: 'friday',
    name: 'Friday',
    tagline: 'Gestão ágil AI-native, Story Quality Score, escrita autônoma e GitHub PR Checks',
    mcpResource: '/v1/mcp/friday',
  },
];
