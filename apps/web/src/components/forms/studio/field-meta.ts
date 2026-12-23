import { AlignLeft, Calendar, CheckSquare, ChevronDown, Circle, EyeOff, Hash, Heading, Link as LinkIcon, ListChecks, Mail, Minus, Phone, ScrollText, SeparatorHorizontal, Star, Type, Upload } from 'lucide-react';
import type { FormFieldType } from '@/lib/forms';

export const FIELD_GROUPS = ['Questions', 'Choices', 'Layout', 'More'] as const;
type Meta = { icon: typeof Type; label: string; group: (typeof FIELD_GROUPS)[number]; newLabel: string };

/** Icon, name and group of every field type, in the order of the library. */
export const FIELD_META: Record<FormFieldType, Meta> = {
  text: { icon: Type, label: 'Text', group: 'Questions', newLabel: 'Short answer' },
  email: { icon: Mail, label: 'Email', group: 'Questions', newLabel: 'Email address' },
  phone: { icon: Phone, label: 'Phone', group: 'Questions', newLabel: 'Phone number' },
  url: { icon: LinkIcon, label: 'Web address', group: 'Questions', newLabel: 'Website' },
  number: { icon: Hash, label: 'Number', group: 'Questions', newLabel: 'Number' },
  date: { icon: Calendar, label: 'Date', group: 'Questions', newLabel: 'Date' },
  textarea: { icon: AlignLeft, label: 'Long text', group: 'Questions', newLabel: 'Message' },
  file: { icon: Upload, label: 'File upload', group: 'Questions', newLabel: 'Upload a file' },
  select: { icon: ChevronDown, label: 'Dropdown', group: 'Choices', newLabel: 'Choose one' },
  radio: { icon: Circle, label: 'One of many', group: 'Choices', newLabel: 'Pick one' },
  multiselect: { icon: ListChecks, label: 'Several', group: 'Choices', newLabel: 'Pick all that apply' },
  checkbox: { icon: CheckSquare, label: 'Tick box', group: 'Choices', newLabel: 'Tick box' },
  rating: { icon: Star, label: 'Stars', group: 'Choices', newLabel: 'Your rating' },
  heading: { icon: Heading, label: 'Heading', group: 'Layout', newLabel: 'Section heading' },
  divider: { icon: Minus, label: 'Line', group: 'Layout', newLabel: 'Line' },
  page_break: { icon: SeparatorHorizontal, label: 'New page', group: 'Layout', newLabel: 'Next step' },
  consent: { icon: ScrollText, label: 'Consent', group: 'More', newLabel: 'Consent' },
  hidden: { icon: EyeOff, label: 'Hidden', group: 'More', newLabel: 'Hidden value' },
};
export const FIELD_TYPES = Object.keys(FIELD_META) as FormFieldType[];
