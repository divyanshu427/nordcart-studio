import { useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { HeroData } from '@nordcart/shared';
import { heroSchema } from '@nordcart/shared';
import { useEditor } from '../../features/campaignEditor/context/EditorContext';
import { FormField } from '../../components/ui/FormField';
import { TextInput } from '../../components/ui/TextInput';
import type { InspectorProps } from '../registry';

export function HeroInspector({ blockId, data }: InspectorProps<'hero'>) {
  const { dispatch } = useEditor();
  const blockIdRef = useRef(blockId);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  const {
    register,
    watch,
    formState: { errors },
    reset,
  } = useForm<HeroData>({
    resolver: zodResolver(heroSchema),
    defaultValues: data,
    mode: 'onChange',
  });

  useEffect(() => {
    if (blockIdRef.current !== blockId) {
      blockIdRef.current = blockId;
      reset(data);
    }
  }, [blockId, reset, data]);

  useEffect(() => {
    const sub = watch((values) => {
      dispatchRef.current({
        type: 'UPDATE_BLOCK_DATA',
        blockId: blockIdRef.current,
        data: values as HeroData,
      });
    });
    return () => sub.unsubscribe();
  }, [watch]);

  return (
    <div className="space-y-4">
      <FormField label="Title" error={errors.title?.message} hint="Max 70 characters">
        <TextInput {...register('title')} error={!!errors.title} placeholder="Your headline" />
      </FormField>

      <FormField label="Subtitle" error={errors.subtitle?.message} hint="Max 120 characters">
        <TextInput {...register('subtitle')} error={!!errors.subtitle} placeholder="Optional subtitle" />
      </FormField>

      <FormField label="Image URL" error={errors.imageUrl?.message}>
        <TextInput {...register('imageUrl')} error={!!errors.imageUrl} placeholder="https://..." />
      </FormField>

      <FormField label="CTA Text" error={errors.ctaText?.message} hint="Max 20 characters">
        <TextInput {...register('ctaText')} error={!!errors.ctaText} placeholder="Shop Now" />
      </FormField>

      <FormField label="CTA Link" error={errors.ctaLink?.message}>
        <TextInput {...register('ctaLink')} error={!!errors.ctaLink} placeholder="https://..." />
      </FormField>
    </div>
  );
}
