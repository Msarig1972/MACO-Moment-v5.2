import * as Select from '@radix-ui/react-select'
import { ChevronDown, ChevronUp, Check } from 'lucide-react'
import { useStore } from '../state/store'

export function AccountFilter() {
  const { accounts, selectedAccountId, setSelectedAccount } = useStore()

  return (
    <Select.Root value={selectedAccountId} onValueChange={(v) => setSelectedAccount(v as any)}>
      <Select.Trigger className="btn min-w-[200px] justify-between">
        <Select.Value />
        <Select.Icon>
          <ChevronDown size={16} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="card p-1">
          <Select.ScrollUpButton className="flex items-center justify-center py-1 text-neutral-400">
            <ChevronUp size={14} />
          </Select.ScrollUpButton>
          <Select.Viewport className="p-1">
            <Item value="all" label="All Accounts" />
            {accounts.map((a) => (
              <Item key={a.id} value={a.id} label={a.name} />
            ))}
          </Select.Viewport>
          <Select.ScrollDownButton className="flex items-center justify-center py-1 text-neutral-400">
            <ChevronDown size={14} />
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}

function Item({ value, label }: { value: string; label: string }) {
  return (
    <Select.Item value={value} className="px-2 py-1.5 rounded-md data-[highlighted]:bg-neutral-800 outline-none flex items-center gap-2">
      <Select.ItemText>{label}</Select.ItemText>
      <Select.ItemIndicator className="ml-auto text-sky-400">
        <Check size={14} />
      </Select.ItemIndicator>
    </Select.Item>
  )
}
