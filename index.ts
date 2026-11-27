import {
    Context, Handler, Types, param, PRIV, ObjectId, db,
} from 'hydrooj';
// 首页模块需要在 HomeHandler 上补一个 getNavigate 方法（与 countdown 插件同一套做法）
import { HomeHandler } from 'hydrooj/src/handler/home';

/**
 * 编程学习导航（个人导航页）
 *
 * 设计要点
 *  - 每个用户拥有自己的分类与站点（`owner` = 用户 uid）。
 *  - `owner = 0` 表示「系统默认导航」，由管理员维护，作用是：
 *      1) 未登录访客看到的内容；
 *      2) 新用户一键复制成自己的导航的模板。
 *  - 历史数据没有 owner 字段，一律按 0（系统默认）处理，保证老数据不丢。
 *
 * 路由
 *  公开     /navigate                                 当前用户的导航页（未登录看系统默认）
 *  个人     /navigate/manage                          我的导航管理
 *           /navigate/manage/category[/add|/:id/edit]  分类新增/编辑
 *           /navigate/manage/site[/add|/:id/edit]      站点新增/编辑
 *           /navigate/manage/category  (POST)          分类保存/删除
 *           /navigate/manage/site      (POST)          站点保存/删除
 *           /navigate/manage/import    (POST)          复制系统默认到我的导航
 *  管理员   /manage/navigate[...]                     与上面一一对应，维护系统默认
 */

const collCat = db.collection('navigate_category');
const collSite = db.collection('navigate');

interface Scope {
    owner: number;
    system: boolean;
    base: string;      // 列表页路由名
}

/** 由请求路径判断当前处于「个人」还是「系统默认」作用域，并做权限校验 */
function scopeOf(h: Handler): Scope {
    const path: string = (h.request as any).path || h.request.url || '';
    if (path.startsWith('/manage/')) {
        if (!h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) throw new Error('无权管理系统默认导航');
        return { owner: 0, system: true, base: 'navigate_admin' };
    }
    if (!h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) throw new Error('请先登录后再管理个人导航');
    return { owner: h.user._id, system: false, base: 'navigate_manage' };
}

/** 老数据没有 owner 字段，按「系统默认」处理 */
function ownerQuery(owner: number) {
    return owner === 0 ? { $or: [{ owner: 0 }, { owner: { $exists: false } }] } : { owner };
}

function normBool(v: any): boolean {
    return v === true || v === 'true' || v === 'on' || v === '1';
}
function normInt(v: any, fallback = 0): number {
    const n = parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) ? n : fallback;
}
/** 允许用户只填域名，自动补协议 */
function normUrl(v: any): string {
    const s = String(v ?? '').trim();
    if (!s) return '';
    return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}
/** 没有自定义图标时，退回站点自身的 favicon */
function iconOf(icon: string, url: string): string {
    if (icon) return icon;
    try { return `${new URL(url).origin}/favicon.ico`; } catch { return ''; }
}
function initialOf(name: string): string {
    return (name || '?').trim().slice(0, 1).toUpperCase();
}

/** 个人 / 系统默认 两套路由名，交给模板直接用，避免模板里写条件判断 */
function routesOf(system: boolean) {
    const k = system ? 'navigate_admin' : 'navigate';
    return {
        base: system ? 'navigate_admin' : 'navigate_manage',
        catAdd: `${k}_category_add`,
        catEdit: `${k}_category_edit`,
        catSubmit: `${k}_category_submit`,
        siteAdd: `${k}_site_add`,
        siteEdit: `${k}_site_edit`,
        siteSubmit: `${k}_site_submit`,
    };
}

async function listCategories(owner: number, onlyActive = false) {
    const q: any = { ...ownerQuery(owner) };
    if (onlyActive) q.active = { $ne: false };
    return collCat.find(q).sort({ order: 1, name: 1 }).toArray();
}
async function listSites(owner: number, onlyActive = false) {
    const q: any = { ...ownerQuery(owner) };
    if (onlyActive) q.active = { $ne: false };
    return collSite.find(q).sort({ order: 1, name: 1 }).toArray();
}

/** 把站点挂到分类下，并补上模板需要的展示字段 */
function groupByCategory(categories: any[], sites: any[]) {
    return categories.map((cat) => ({
        ...cat,
        sites: sites
            .filter((s) => String(s.categoryId || '') === String(cat._id))
            .map((s) => ({
                ...s,
                iconUrl: iconOf(s.icon, s.url),
                initial: initialOf(s.name),
            })),
    })).filter((cat) => cat.sites.length > 0);
}

/**
 * 站点内功能入口：直接读插件通过 injectUI 注册的 UI 节点（Nav / UserDropdown），
 * 用节点自带的 checker 按当前用户过滤，所以「学生只看到能访问的」是自动的。
 * 超级管理员额外收进 ControlPanel / DomainManage，并且跳过 checker（全部可见）。
 */
const FEATURE_GROUPS: Array<[string, string]> = [
    ['Nav', '站点功能'],
    ['UserDropdown', '个人功能'],
];
const FEATURE_GROUPS_ADMIN: Array<[string, string]> = [
    ['ControlPanel', '系统管理'],
    ['DomainManage', '域管理'],
];

function collectFeatureGroups(h: Handler, withAdmin: boolean) {
    const ui = (global as any).Hydro?.ui;
    if (!ui || typeof ui.getNodes !== 'function') return [];
    // 自己这条不用重复列出来
    const seen = new Set<string>(['navigate']);
    const out: any[] = [];
    const groups = withAdmin ? [...FEATURE_GROUPS, ...FEATURE_GROUPS_ADMIN] : FEATURE_GROUPS;
    for (const [ns, title] of groups) {
        let nodes: any[] = [];
        try {
            nodes = ui.getNodes(ns) || [];
        } catch {
            nodes = [];
        }
        const sites: any[] = [];
        for (const node of nodes) {
            if (!node || !node.name || seen.has(node.name)) continue;
            if (!withAdmin) {
                let ok = false;
                try {
                    ok = !!node.checker(h);
                } catch {
                    ok = false;
                }
                if (!ok) continue;
            }
            const args = node.args || {};
            let href = '';
            try {
                if (typeof args.url === 'string' && args.url) href = args.url;
                else {
                    const query = typeof args.query === 'function' ? args.query(h) : undefined;
                    href = h.url(node.name, query ? { query } : {});
                }
            } catch {
                continue;
            }
            if (!href || href.includes('undefined')) continue;
            seen.add(node.name);
            const display = String(args.displayName || '');
            sites.push({
                name: display ? h.translate(display) : h.translate(node.name),
                url: href,
                icon: args.icon || '',
                initial: initialOf(display || node.name),
            });
        }
        if (sites.length) out.push({ name: title, sites });
    }
    return out;
}

class NavigateHandler extends Handler {
    async get() {
        const uid = this.user.hasPriv(PRIV.PRIV_USER_PROFILE) ? this.user._id : 0;
        let mine = false;
        let categories: any[] = [];
        let sites: any[] = [];

        if (uid) {
            categories = await listCategories(uid, true);
            sites = await listSites(uid, true);
            mine = categories.length > 0 || sites.length > 0;
        }
        const useDefault = !mine;
        if (useDefault) {
            categories = await listCategories(0, true);
            sites = await listSites(0, true);
        }

        this.response.template = 'navigate_index.html';
        this.response.body = {
            categories: groupByCategory(categories, sites),
            features: collectFeatureGroups(this, this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM)),
            mine,                       // 当前展示的是「我的导航」还是「系统默认」
            canImport: !mine && !!uid,  // 登录用户可一键把系统默认复制成自己的
            loggedIn: !!uid,
        };
    }
}

/** 列表页：个人管理与系统默认管理共用，靠请求路径区分作用域 */
class NavigateManageHandler extends Handler {
    async get() {
        const scope = scopeOf(this);
        const categories = await listCategories(scope.owner);
        const sites = await listSites(scope.owner);
        const nameMap: Record<string, string> = {};
        for (const c of categories) nameMap[String(c._id)] = c.name;

        this.response.template = 'navigate_manage.html';
        this.response.body = {
            isSystem: scope.system,
            routes: routesOf(scope.system),
            categories,
            sites: sites.map((s) => ({ ...s, catName: nameMap[String(s.categoryId || '')] || '未分类' })),
            categoryCount: categories.length,
            siteCount: sites.length,
        };
    }
}

class NavigateCategoryFormHandler extends Handler {
    @param('id', Types.ObjectId, true)
    async get(domainId: string, id?: ObjectId) {
        const scope = scopeOf(this);
        let category: any = null;
        if (id) {
            category = await collCat.findOne({ _id: id, ...ownerQuery(scope.owner) });
            if (!category) {
                this.response.redirect = this.url(scope.base);
                return;
            }
        }
        this.response.template = 'navigate_category_form.html';
        this.response.body = { category, isSystem: scope.system, routes: routesOf(scope.system) };
    }
}

class NavigateCategorySubmitHandler extends Handler {
    // 注意：字段名不能叫 operation —— Hydro 会按 operation 的值去调用 postCreate/postUpdate 等方法
    @param('op', Types.String, true)
    @param('id', Types.ObjectId, true)
    @param('name', Types.String, true)
    @param('description', Types.String, true)
    @param('order', Types.String, true)
    @param('active', Types.String, true)
    async post(
        domainId: string, op: string, id: ObjectId,
        name: string, description: string, order: string, active: string,
    ) {
        const scope = scopeOf(this);
        op = op || (id ? 'update' : 'create');

        if (op === 'delete' && id) {
            await collCat.deleteOne({ _id: id, ...ownerQuery(scope.owner) });
            const remain = await collCat.find(ownerQuery(scope.owner)).toArray();
            const ids = remain.map((c) => c._id);
            await collSite.deleteMany({ ...ownerQuery(scope.owner), categoryId: { $nin: ids } });
        } else if (op === 'update' && id) {
            await collCat.updateOne({ _id: id, ...ownerQuery(scope.owner) }, {
                $set: {
                    name: String(name || '').trim(),
                    description: String(description || '').trim(),
                    order: normInt(order),
                    active: normBool(active),
                    updatedAt: new Date(),
                },
            });
        } else {
            await collCat.insertOne({
                owner: scope.owner,
                name: String(name || '').trim(),
                description: String(description || '').trim(),
                order: normInt(order),
                active: normBool(active),
                createdAt: new Date(),
            });
        }
        this.response.redirect = this.url(scope.base);
    }
}

class NavigateSiteFormHandler extends Handler {
    @param('id', Types.ObjectId, true)
    async get(domainId: string, id?: ObjectId) {
        const scope = scopeOf(this);
        const categories = await listCategories(scope.owner);
        let site: any = null;
        if (id) {
            site = await collSite.findOne({ _id: id, ...ownerQuery(scope.owner) });
            if (!site) {
                this.response.redirect = this.url(scope.base);
                return;
            }
        }
        const selectedId = String(site?.categoryId || '');
        this.response.template = 'navigate_site_form.html';
        this.response.body = {
            site,
            isSystem: scope.system,
            routes: routesOf(scope.system),
            categories: categories.map((c) => ({ ...c, selected: String(c._id) === selectedId })),
            hasCategory: categories.length > 0,
        };
    }
}

class NavigateSiteSubmitHandler extends Handler {
    @param('op', Types.String, true)
    @param('id', Types.ObjectId, true)
    @param('categoryId', Types.ObjectId, true)
    @param('name', Types.String, true)
    @param('description', Types.String, true)
    @param('url', Types.String, true)
    @param('icon', Types.String, true)
    @param('order', Types.String, true)
    @param('active', Types.String, true)
    async post(
        domainId: string, op: string, id: ObjectId, categoryId: ObjectId,
        name: string, description: string, url: string, icon: string,
        order: string, active: string,
    ) {
        const scope = scopeOf(this);
        op = op || (id ? 'update' : 'create');

        if (op === 'delete' && id) {
            await collSite.deleteOne({ _id: id, ...ownerQuery(scope.owner) });
        } else if (!categoryId || !String(name || '').trim() || !normUrl(url)) {
            throw new Error('分类、名称与网址为必填项');
        } else if (op === 'update' && id) {
            await collSite.updateOne({ _id: id, ...ownerQuery(scope.owner) }, {
                $set: {
                    categoryId,
                    name: String(name).trim(),
                    description: String(description || '').trim(),
                    url: normUrl(url),
                    icon: String(icon || '').trim(),
                    order: normInt(order),
                    active: normBool(active),
                    updatedAt: new Date(),
                },
            });
        } else {
            await collSite.insertOne({
                owner: scope.owner,
                categoryId,
                name: String(name).trim(),
                description: String(description || '').trim(),
                url: normUrl(url),
                icon: String(icon || '').trim(),
                order: normInt(order),
                active: normBool(active),
                createdAt: new Date(),
            });
        }
        this.response.redirect = this.url(scope.base);
    }
}

/** 把系统默认导航复制一份成当前用户自己的（分类 id 需要重新映射） */
class NavigateImportDefaultsHandler extends Handler {
    async post() {
        const uid = this.user._id;
        const cats = await collCat.find(ownerQuery(0)).sort({ order: 1 }).toArray();
        const sites = await collSite.find(ownerQuery(0)).toArray();

        const idMap: Record<string, ObjectId> = {};
        for (const c of cats) {
            const res = await collCat.insertOne({
                owner: uid,
                name: c.name,
                description: c.description || '',
                order: c.order || 0,
                active: c.active !== false,
                createdAt: new Date(),
            });
            idMap[String(c._id)] = res.insertedId;
        }
        for (const s of sites) {
            await collSite.insertOne({
                owner: uid,
                categoryId: idMap[String(s.categoryId || '')] || null,
                name: s.name,
                description: s.description || '',
                url: s.url,
                icon: s.icon || '',
                order: s.order || 0,
                active: s.active !== false,
                createdAt: new Date(),
            });
        }
        this.response.redirect = this.url('navigate_manage');
    }
}

/**
 * 首页模块
 *
 * Hydro 首页会遍历 `hydrooj.homepage` 配置里的模块名，并调用 `get<模块名>` 取数据
 * （见 hydrooj/src/handler/home.ts 的 HomeHandler.get）。这里补一个 getNavigate，
 * 让首页能直接渲染出用户自己的导航概览；配置值可以是条数，例如 `navigate: 8`。
 */
// 注意：HomeHandler 是按 this[get<Key>](domainId, column[name]) 调用的，第一个参数是 domainId，
// 配置里的条数才是第二个参数（少了 domainId 会把 domainId 当成条数，导致配置不生效）。
(HomeHandler.prototype as any).getNavigate = async function getNavigate(domainId: string, payload: any) {
    const limit = typeof payload === 'number' && payload > 0 ? payload : 12;
    const uid = (this.user && this.user.hasPriv(PRIV.PRIV_USER_PROFILE)) ? this.user._id : 0;
    let mine = false;
    let cats: any[] = [];
    let sites: any[] = [];
    if (uid) {
        cats = await listCategories(uid, true);
        sites = await listSites(uid, true);
        mine = cats.length > 0 || sites.length > 0;
    }
    if (!mine) {
        cats = await listCategories(0, true);
        sites = await listSites(0, true);
    }

    const groups = [];
    let left = limit;
    for (const g of groupByCategory(cats, sites)) {
        if (left <= 0) break;
        const part = g.sites.slice(0, left);
        groups.push({ ...g, sites: part });
        left -= part.length;
    }
    return {
        categories: groups,
        mine,
        loggedIn: !!uid,
        siteCount: sites.filter((s) => s.active !== false).length,
    };
};

export async function apply(ctx: Context) {
    // ---- 公开：导航页 ----
    ctx.Route('navigate', '/navigate', NavigateHandler);

    // ---- 个人：我的导航 ----
    ctx.Route('navigate_manage', '/navigate/manage', NavigateManageHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_category_add', '/navigate/manage/category/add', NavigateCategoryFormHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_category_edit', '/navigate/manage/category/:id/edit', NavigateCategoryFormHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_category_submit', '/navigate/manage/category', NavigateCategorySubmitHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_site_add', '/navigate/manage/site/add', NavigateSiteFormHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_site_edit', '/navigate/manage/site/:id/edit', NavigateSiteFormHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_site_submit', '/navigate/manage/site', NavigateSiteSubmitHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('navigate_import', '/navigate/manage/import', NavigateImportDefaultsHandler, PRIV.PRIV_USER_PROFILE);

    // ---- 管理员：系统默认导航 ----
    ctx.Route('navigate_admin', '/manage/navigate', NavigateManageHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_category_add', '/manage/navigate/category/add', NavigateCategoryFormHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_category_edit', '/manage/navigate/category/:id/edit', NavigateCategoryFormHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_category_submit', '/manage/navigate/category', NavigateCategorySubmitHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_site_add', '/manage/navigate/site/add', NavigateSiteFormHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_site_edit', '/manage/navigate/site/:id/edit', NavigateSiteFormHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('navigate_admin_site_submit', '/manage/navigate/site', NavigateSiteSubmitHandler, PRIV.PRIV_EDIT_SYSTEM);

    // 导航页入口：顶栏 + 用户菜单，方便随时打开
    ctx.injectUI('Nav', 'navigate', { prefix: 'navigate', displayName: '导航', icon: 'explore' });
    ctx.injectUI('UserDropdown', 'navigate', { icon: 'explore', displayName: '编程学习导航' });
    ctx.injectUI('ControlPanel', 'navigate_admin', { icon: 'explore' });

    ctx.i18n.load('zh', {
        navigate: '编程学习导航',
        navigate_manage: '我的导航',
        navigate_admin: '导航管理',
        navigate_index: '编程学习导航',
        navigate_category_add: '添加分类',
        navigate_category_edit: '编辑分类',
        navigate_site_add: '添加网站',
        navigate_site_edit: '编辑网站',
    });
}
