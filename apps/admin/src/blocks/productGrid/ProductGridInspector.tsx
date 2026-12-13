import { useEffect, useRef } from 'react';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import type { ProductGridData } from '@nordcart/shared';
import { productGridSchema } from '@nordcart/shared';
import { useEditor } from '../../features/campaignEditor/context/EditorContext';
import { FormField } from '../../components/ui/FormField';
import { TextInput } from '../../components/ui/TextInput';
import { SelectInput } from '../../components/ui/SelectInput';
import { Button } from '../../components/ui/Button';
import type { InspectorProps } from '../registry';

const LAYOUT_OPTIONS = [
  { value: '2', label: '2 columns' },
  { value: '3', label: '3 columns' },
  { value: '4', label: '4 columns' },
];

export function ProductGridInspector({ blockId, data }: InspectorProps<'productGrid'>) {
  const { dispatch } = useEditor();
  const blockIdRef = useRef(blockId);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  const {
    register,
    watch,
    control,
    formState: { errors },
    reset,
  } = useForm<ProductGridData>({
    resolver: zodResolver(productGridSchema),
    defaultValues: data,
    mode: 'onChange',
  });

  const { fields, append, remove } = useFieldArray({ control, name: 'products' });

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
        data: values as ProductGridData,
      });
    });
    return () => sub.unsubscribe();
  }, [watch]);

  return (
    <div className="space-y-4">
      <FormField label="Section Title" error={errors.title?.message}>
        <TextInput {...register('title')} placeholder="Featured Products" />
      </FormField>

      <FormField label="Layout" error={errors.layout?.message}>
        <SelectInput
          {...register('layout', { valueAsNumber: true })}
          options={LAYOUT_OPTIONS}
        />
      </FormField>

      <FormField label="Max Items" error={errors.maxItems?.message}>
        <TextInput
          {...register('maxItems', { valueAsNumber: true })}
          type="number"
          min={1}
          max={12}
        />
      </FormField>

      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-xs font-medium text-gray-700">
            Products ({fields.length})
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              append({
                id: `prod-${Date.now()}`,
                name: '',
                price: 0,
                imageUrl: 'https://placehold.co/300x300/e2e8f0/1e293b?text=Product',
                badge: '',
              })
            }
            disabled={fields.length >= 12}
          >
            <Plus className="h-3 w-3" />
            Add
          </Button>
        </div>

        {typeof errors.products?.message === 'string' && (
          <p className="text-xs text-red-600 mb-2">{errors.products.message}</p>
        )}

        <div className="space-y-3">
          {fields.map((field, idx) => (
            <div key={field.id} className="rounded-lg border border-gray-200 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-gray-500">Product {idx + 1}</span>
                <button
                  type="button"
                  onClick={() => remove(idx)}
                  className="text-gray-400 hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              <TextInput
                {...register(`products.${idx}.id`)}
                placeholder="SKU / ID"
                className="text-xs"
              />
              <TextInput
                {...register(`products.${idx}.name`)}
                placeholder="Product name"
                className="text-xs"
              />
              <TextInput
                {...register(`products.${idx}.price`, { valueAsNumber: true })}
                type="number"
                step="0.01"
                placeholder="Price"
                className="text-xs"
              />
              <TextInput
                {...register(`products.${idx}.imageUrl`)}
                placeholder="Image URL"
                className="text-xs"
              />
              <TextInput
                {...register(`products.${idx}.badge`)}
                placeholder="Badge (optional)"
                className="text-xs"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
