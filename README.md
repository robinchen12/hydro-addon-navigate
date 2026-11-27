# 编程学习导航

> navigate 1.0.4 · HydroOJ 插件

编程学习导航页（可后台增删站点/分类）。已多次迭代：1.0.1 重构为「个人导航 + 系统默认」双份

## 演示视频

> [观看中文配音介绍视频](https://github.com/robinchen12/hydro-addon-navigate/releases/tag/video)（1280×720，约 1 分钟）

## 功能

- 编程学习导航页（可后台增删站点/分类）
- 已多次迭代：1.0.1 重构为「个人导航 + 系统默认」双份

## 路由

`/navigate`、`/navigate/manage/*`、`/manage/navigate/*`

## 安装

```bash
# 1. 放进 Hydro 的 addons 目录
git clone https://github.com/robinchen12/hydro-addon-navigate.git /root/.hydro/addons/navigate

# 2. 登记到 /root/.hydro/addon.json 的 addons 数组
#    形如 "/root/.hydro/addons/navigate"

# 3. 重启
pm2 restart hydrooj
```

## 配置

安装后在「控制面板 → 系统设置」中搜索 `navigate` 对应的配置项。部分插件需要先安装同站点的其他插件（如宠物/课程依赖硬币系统），请按「功能」一节说明准备。

## 兼容

- HydroOJ 5.x Community
- Node.js 18+

## License

MIT，详见 [LICENSE](./LICENSE)

## 致谢

本项目基于 QLUOJ 社区插件 二次开发，原作品版权归原作者所有。
