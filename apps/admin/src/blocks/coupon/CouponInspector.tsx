import { useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { CouponData } from '@nordcart/shared';
import { couponSchema } from '@nordcart/shared';
import { useEditor } from '../../features/campaignEditor/context/EditorContext';
import { FormField } from '../../components/ui/FormField';
import { TextInput } from '../../components/ui/TextInput';
import { TextArea } from '../../components/ui/TextArea';
import type { InspectorProps } from '../registry';

export function CouponInspector({ blockId, data }: InspectorProps<'coupon'>) {
  const { dispatch } = useEditor();
  const blockIdRef = useRef(blockId);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  const {
    register,
    watch,
    formState: { errors },
    reset,
  } = useForm<CouponData>({
    resolver: zodResolver(couponSchema),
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
        data: values as CouponData,
      });
    });
    return () => sub.unsubscribe();
  }, [watch]);

  return (
    <div className="space-y-4">
      <FormField label="Headline" error={errors.headline?.message} hint="Max 60 characters">
        <TextInput {...register('headline')} error={!!errors.headline} placeholder="Get 10% Off" />
      </FormField>

      <FormField label="Coupon Code" error={errors.code?.message} hint="3–12 uppercase alphanumeric">
        <TextInput
          {...register('code')}
          error={!!errors.code}
          placeholder="SAVE10"
          className="font-mono uppercase tracking-wider"
        />
      </FormField>

      <FormField label="Subtext" error={errors.subtext?.message}>
        <TextInput {...register('subtext')} error={!!errors.subtext} placeholder="Min order €40" />
      </FormField>

      <FormField label="Terms" error={errors.terms?.message}>
        <TextArea {...register('terms')} error={!!errors.terms} placeholder="Terms and conditions..." />
      </FormField>

      <FormField label="Expires At" error={errors.expiresAt?.message}>
        <TextInput
          {...register('expiresAt')}
          type="datetime-local"
          error={!!errors.expiresAt}
        />
      </FormField>

      <FormField label="CTA Label" error={errors.ctaLabel?.message} hint="Default: Copy Code">
        <TextInput {...register('ctaLabel')} error={!!errors.ctaLabel} placeholder="Copy Code" />
      </FormField>
    </div>
  );
}
