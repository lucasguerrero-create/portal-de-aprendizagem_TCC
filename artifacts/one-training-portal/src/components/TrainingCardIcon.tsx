import {
  Award, BarChart3, Building2, GraduationCap, HardHat, MessageSquareText, Send,
  ShieldCheck, UserRound, Users, Laptop, HeartPulse, FileCheck2, Leaf, Headset,
  LockKeyhole, Scale, ClipboardCheck, Target, Lightbulb, Wrench, Handshake, type LucideIcon,
} from 'lucide-react';
import type { TrainingCardIconName } from '../portalTypes';

export const trainingCardIconOptions: { id: TrainingCardIconName; label: string; Icon: LucideIcon }[] = [
  { id: 'shield', label: 'Segurança', Icon: ShieldCheck },
  { id: 'building', label: 'Empresa', Icon: Building2 },
  { id: 'hardhat', label: 'Segurança do trabalho', Icon: HardHat },
  { id: 'users', label: 'Equipe', Icon: Users },
  { id: 'training', label: 'Treinamento', Icon: GraduationCap },
  { id: 'send', label: 'Comunicação', Icon: Send },
  { id: 'feedback', label: 'Feedback', Icon: MessageSquareText },
  { id: 'award', label: 'Reconhecimento', Icon: Award },
  { id: 'person', label: 'Pessoa', Icon: UserRound },
  { id: 'metrics', label: 'Indicadores', Icon: BarChart3 },
  { id: 'technology', label: 'Tecnologia', Icon: Laptop },
  { id: 'health', label: 'Saúde e bem-estar', Icon: HeartPulse },
  { id: 'documents', label: 'Documentos e políticas', Icon: FileCheck2 },
  { id: 'environment', label: 'Meio ambiente', Icon: Leaf },
  { id: 'service', label: 'Atendimento', Icon: Headset },
  { id: 'privacy', label: 'Privacidade e proteção de dados', Icon: LockKeyhole },
  { id: 'ethics', label: 'Ética e conformidade', Icon: Scale },
  { id: 'quality', label: 'Qualidade e processos', Icon: ClipboardCheck },
  { id: 'goals', label: 'Metas e resultados', Icon: Target },
  { id: 'innovation', label: 'Inovação', Icon: Lightbulb },
  { id: 'maintenance', label: 'Manutenção', Icon: Wrench },
  { id: 'partnership', label: 'Parcerias e colaboração', Icon: Handshake },
];

export function TrainingCardIcon({ name, size = 16 }: { name: TrainingCardIconName; size?: number }) {
  const Icon = trainingCardIconOptions.find(option => option.id === name)?.Icon;
  return Icon ? <Icon size={size} strokeWidth={1.7} aria-hidden="true" /> : null;
}
