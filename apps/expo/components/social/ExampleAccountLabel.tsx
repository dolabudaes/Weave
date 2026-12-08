import { Text } from "@/components/ui/Text";

export function ExampleAccountLabel({ example }: { example?: boolean }) {
  if (!example) return null;
  return <Text variant="small" muted>Demo</Text>;
}
