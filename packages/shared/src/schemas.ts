import { z } from 'zod';

const optionalString = z.string().optional().or(z.literal(''));

export const heroSchema = z
  .object({
    title: z.string().min(1, 'Title is required').max(70, 'Max 70 characters'),
    subtitle: z.string().max(120, 'Max 120 characters').optional().or(z.literal('')),
    imageUrl: z.string().url('Must be a valid URL'),
    ctaText: z.string().max(20, 'Max 20 characters').optional().or(z.literal('')),
    ctaLink: z.string().url('Must be a valid URL').optional().or(z.literal('')),
  })
  .refine((d) => !d.ctaText || d.ctaLink, {
    message: 'CTA link is required when CTA text is provided',
    path: ['ctaLink'],
  });

export const couponSchema = z.object({
  code: z
    .string()
    .min(1, 'Code is required')
    .regex(/^[A-Z0-9]{3,12}$/, 'Must be 3–12 uppercase alphanumeric characters'),
  headline: z.string().min(1, 'Headline is required').max(60, 'Max 60 characters'),
  subtext: optionalString.pipe(z.string().max(100, 'Max 100 characters').optional()),
  terms: optionalString.pipe(z.string().max(500, 'Max 500 characters').optional()),
  expiresAt: optionalString,
  ctaLabel: optionalString.pipe(z.string().max(20, 'Max 20 characters').optional()),
});

export const productItemSchema = z.object({
  id: z.string().min(1, 'Product ID is required'),
  name: z.string().min(1, 'Product name is required'),
  price: z.number().positive('Price must be positive'),
  imageUrl: z.string().url('Must be a valid URL'),
  badge: optionalString,
});

export const productGridSchema = z
  .object({
    title: optionalString,
    layout: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    products: z
      .array(productItemSchema)
      .min(1, 'At least one product is required')
      .max(12, 'Maximum 12 products'),
    maxItems: z.number().int().min(1).max(12).default(8),
  })
  .refine(
    (d) => {
      const ids = d.products.map((p) => p.id);
      return new Set(ids).size === ids.length;
    },
    { message: 'Products must have unique IDs', path: ['products'] },
  );

export const blockSchemas = {
  hero: heroSchema,
  coupon: couponSchema,
  productGrid: productGridSchema,
} as const;

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ id: z.string(), type: z.literal('hero'), data: heroSchema }),
  z.object({ id: z.string(), type: z.literal('coupon'), data: couponSchema }),
  z.object({ id: z.string(), type: z.literal('productGrid'), data: productGridSchema }),
]);

export const campaignConfigSchema = z.object({
  blocks: z.array(blockSchema),
});
