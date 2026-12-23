import { Router } from 'express';
import { z } from 'zod';
import { memoryImageUpload } from '../../shared/files/storage.js';
import { handle, ok } from '../../shared/http/response.js';
import { accessOf, auditContext, can, requirePermission as needs } from '../identity/index.js';
import * as website from './admin.service.js';

/** Website admin API — /api/v1/admin/website/* (docs/03, docs/13 §13.0). */
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const text = (max) => z.string().trim().max(max).default('');
const must = (max, message) => z.string().trim().min(1, message).max(max);
const flag = z.preprocess((value) => value === true || value === 'true' || value === 1, z.boolean());
const slug = optional(z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use small letters, digits and hyphens').max(110));
/** Only our own files or https pictures; banner buttons open a page of this website. */
const image = z.string().trim().max(255).regex(/^$|^(\/(?!\/)|https:\/\/)[^\s"'<>\\]*$/, 'Choose a photo').default('');
const link = z.string().trim().max(255).regex(/^$|^\/(?!\/)[^\s"'<>\\]*$/, 'Use a page of this website, such as /admissions').default('');
const when = optional(z.iso.datetime({ offset: true }));
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(5).max(100).default(20), q: optional(z.string().trim().max(100)) };

const list = (item) => z.array(item).min(1, 'Add at least one line').max(40);
const heading = text(160);
const block = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), title: must(160, 'Write a heading'), text: must(6000, 'Write the text') }),
  z.object({ type: z.literal('feature'), title: must(160, 'Write a heading'), text: must(4000, 'Write the text'), image, imageAlt: text(200), points: z.array(must(200, 'Write the point')).max(10).default([]), reverse: flag }),
  z.object({ type: z.literal('cards'), title: heading, items: list(z.object({ title: must(120, 'Write a title'), text: text(800), image })) }),
  z.object({ type: z.literal('gallery'), title: heading, items: list(z.object({ image: image.refine(Boolean, 'Choose a photo'), caption: text(160) })) }),
  z.object({ type: z.literal('list'), title: heading, items: list(must(300, 'Write the line')) }),
  z.object({ type: z.literal('table'), title: heading, columns: z.array(must(80, 'Name the column')).min(1).max(8), rows: list(z.array(z.string().trim().max(600)).max(8)) }).refine((table) => table.rows.every((row) => row.length === table.columns.length), 'Every row needs a value for each column'),
  z.object({ type: z.literal('stats'), items: list(z.object({ value: must(20, 'Write the number'), label: must(80, 'Write the label') })).max(8) }),
  z.object({ type: z.literal('timeline'), items: list(z.object({ year: must(20, 'Write the year'), title: must(160, 'Write a title'), text: text(600) })) }),
]);
const pageContent = z.object({ version: z.number().int(), title: must(190, 'Write a title'), subtitle: text(300), heroImageUrl: image, seoTitle: text(190), seoDescription: text(300), sections: z.array(block).max(40) });
const post = z.object({ version: z.number().int().optional(), postType: z.enum(['news', 'notice', 'event']), title: z.string().trim().min(5, 'Write a title').max(220), slug, excerpt: text(400), bodySource: text(60_000), coverImageUrl: image, eventStartsAt: when, eventEndsAt: when, venueRoomId: optional(id), venueText: text(190), publish: z.union([z.literal('draft'), z.literal('now'), z.iso.datetime({ offset: true })]) });
const ITEMS = {
  banners: z.object({ eyebrow: text(80), title: must(190, 'Write a title'), subtitle: text(300), ctaLabel: text(60), ctaUrl: link, secondaryCtaLabel: text(60), secondaryCtaUrl: link, imageUrl: image.refine(Boolean, 'Choose a photo'), startsAt: when, endsAt: when })
    .refine((row) => Boolean(row.ctaLabel) === Boolean(row.ctaUrl), { path: ['ctaUrl'], message: 'A button needs a text and a link' }).refine((row) => Boolean(row.secondaryCtaLabel) === Boolean(row.secondaryCtaUrl), { path: ['secondaryCtaUrl'], message: 'A button needs a text and a link' }),
  faqs: z.object({ category: must(40, 'Choose a group'), question: z.string().trim().min(5, 'Write the question').max(300), answer: z.string().trim().min(5, 'Write the answer').max(5000), isPublic: flag }),
  leadership: z.object({ name: must(150, 'Write the name'), title: must(150, 'Write the post'), message: text(3000), photoUrl: image }),
  testimonials: z.object({ name: must(150, 'Write the name'), programLabel: must(150, 'Write the programme'), quote: z.string().trim().min(10, 'Write the words').max(600), photoUrl: image, isPublic: flag }),
};
/** Quotes have no permission of their own; they are home-page content like banners. */
const CODE = { banners: 'banners', faqs: 'faqs', leadership: 'leadership', testimonials: 'banners' };

const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);
const page = (response, { rows, count, summary }, query) => response.status(200).json({ success: true, data: { rows, summary }, meta: { page: query.page, pageSize: query.pageSize, total: count, totalPages: Math.max(1, Math.ceil(count / query.pageSize)) } });

export const websiteRouter = Router();
const route = (method, path, code, work, message) => websiteRouter[method](`/website${path}`, needs(code), handle(async (request, response) => ok(response, await work(request) ?? null, message)));
const paged = (path, code, extra, work) => websiteRouter.get(`/website${path}`, needs(code), handle(async (request, response) => { const query = z.object({ ...paging, ...extra }).parse(request.query); page(response, await work(query), query); }));

route('get', '/pages', 'content.pages.view', website.listPages);
route('get', '/pages/:id', 'content.pages.view', (request) => website.pageDetail(param(request)));
route('post', '/pages', 'content.pages.create', (request) => website.createPage(z.object({ title: z.string().trim().min(3, 'Write a title').max(190), slug }).parse(request.body), actor(request)), 'Page added');
route('put', '/pages/:id', 'content.pages.update', (request) => website.saveDraft(param(request), pageContent.parse(request.body), actor(request)), 'Draft saved');
route('post', '/pages/:id/publish', 'content.pages.publish', (request) => website.publishPage(param(request), z.number().int().parse(request.body.version), actor(request)), 'Page published');
const change = (action, code, message) => route('post', `/pages/:id/${action}`, code, (request) => website.pageAction(param(request), { action, ...z.object({ version: z.number().int(), versionId: optional(id) }).parse(request.body) }, actor(request)), message);
change('unpublish', 'content.pages.publish', 'Page taken off the website'); change('discard', 'content.pages.update', 'Draft removed'); change('restore', 'content.pages.update', 'Earlier version is in the draft');
route('delete', '/pages/:id', 'content.pages.delete', (request) => website.deletePage(param(request), actor(request)), 'Page deleted');

paged('/posts', 'content.posts.view', { type: optional(z.enum(['news', 'notice', 'event'])), state: optional(z.enum(['draft', 'scheduled', 'live'])) }, website.listPosts);
route('get', '/posts/:id', 'content.posts.view', (request) => website.postDetail(param(request)));
route('post', '/preview', 'content.posts.view', (request) => website.previewText(z.object({ source: text(60_000) }).parse(request.body).source));
const mayPublish = async (request) => can(await accessOf(request), 'content.posts.publish');
route('post', '/posts', 'content.posts.create', async (request) => website.savePost(null, post.parse(request.body), actor(request), await mayPublish(request)), 'Post saved');
route('put', '/posts/:id', 'content.posts.update', async (request) => website.savePost(param(request), post.parse(request.body), actor(request), await mayPublish(request)), 'Post saved');
route('delete', '/posts/:id', 'content.posts.delete', (request) => website.deletePost(param(request), actor(request)), 'Post deleted');

for (const [kind, schema] of Object.entries(ITEMS)) {
  const code = `content.${CODE[kind]}`;
  route('get', `/${kind}`, `${code}.view`, () => website.listItems(kind));
  route('post', `/${kind}`, `${code}.create`, (request) => website.saveItem(kind, null, schema.parse(request.body), actor(request)), 'Added');
  route('put', `/${kind}/order`, `${code}.update`, (request) => website.orderItems(kind, z.array(id).max(200).parse(request.body.ids), actor(request)), 'Order saved');
  route('put', `/${kind}/:id`, `${code}.update`, (request) => website.saveItem(kind, param(request), schema.parse(request.body), actor(request)), 'Saved');
  route('delete', `/${kind}/:id`, `${code}.delete`, (request) => website.deleteItem(kind, param(request), actor(request)), 'Deleted');
}

paged('/media', 'content.media.view', {}, website.listMedia);
route('get', '/media/:id', 'content.media.view', (request) => website.mediaDetail(param(request)));
const photo = z.object({ title: text(160), credit: text(200) });
websiteRouter.post('/website/media', needs('content.media.create'), memoryImageUpload.single('file'), handle(async (request, response) => ok(response, await website.uploadMedia(request.file, photo.parse(request.body), actor(request)), 'Photo added')));
route('put', '/media/:id', 'content.media.update', (request) => website.updateMedia(param(request), photo.extend({ title: must(160, 'Write a title') }).parse(request.body), actor(request)), 'Photo saved');
route('delete', '/media/:id', 'content.media.delete', (request) => website.deleteMedia(param(request), actor(request)), 'Photo deleted');

paged('/messages', 'content.contact-messages.view', { status: optional(z.enum(['new', 'read', 'replied', 'archived'])) }, website.listMessages);
route('put', '/messages/:id', 'content.contact-messages.update', (request) => website.updateMessage(param(request), z.object({ status: optional(z.enum(['new', 'read', 'replied', 'archived'])), note: z.string().trim().max(1000).optional() }).parse(request.body), actor(request)), 'Message updated');
route('delete', '/messages/:id', 'content.contact-messages.delete', (request) => website.deleteMessage(param(request), actor(request)), 'Message deleted');
