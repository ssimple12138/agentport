import YAML from 'yaml';

export function parseYamlDocument<T = unknown>(content: string): T {
  return YAML.parse(content) as T;
}

export function stringifyYamlDocument(value: unknown): string {
  return YAML.stringify(value);
}
