# Docker 部署指南

如果服务器已经运行 Traefik 并占用宿主机 80/443 端口，请改用 [现有 Traefik 部署教程](DEPLOY-TRAEFIK.md)。

本指南会把 OmisePay 部署为两个 Docker 服务：OmisePay 应用和 Nginx。Nginx 负责 HTTPS，应用容器只在服务器本机的 `127.0.0.1:3000` 监听。`data/` 保存支付记录与邮件发送状态，容器更新后仍会保留。

## 1. 准备部署主机

准备一台运行 Linux 的服务器，并安装 Docker Engine 和 Docker Compose plugin。安装步骤请看 [Docker Engine 安装文档](https://docs.docker.com/engine/install/) 与 [Compose plugin 安装文档](https://docs.docker.com/compose/install/linux/)。

服务器至少需要：

- 能访问 Docker Hub、npm 和 Omise API 的网络。
- 一个指向服务器公网 IP 的域名，例如 `pay.example.com`。
- Omise Public Key 与 Secret Key。先用测试密钥验证部署，再换成 Live 密钥。
- 域名的 TLS 证书和私钥。你可以使用现有证书，或从证书服务商申请。

确认 Docker 命令可用：

```bash
docker --version
docker compose version
```

两条命令都应显示版本号。若当前用户没有权限运行 Docker，请按服务器系统说明配置权限，或在命令前加 `sudo`。

## 2. 制作部署包

在 OmisePay 源码目录运行打包脚本：

```bash
bash scripts/package-docker.sh
```

脚本会在项目根目录生成 `omisepay-deploy.tar.gz`。它使用明确的文件清单，包含 Docker 构建所需的源码、静态资源、锁文件和部署配置。它不会打包 `.env`、证书、私钥、`node_modules` 或 `dist`。

你也可以指定输出位置：

```bash
bash scripts/package-docker.sh /tmp/omisepay-deploy.tar.gz
```

检查包内文件：

```bash
tar -tzf omisepay-deploy.tar.gz | head -40
```

包内应有 `Dockerfile`、`docker-compose.yml`、`nginx.conf`、`.env.example`、`DEPLOY.md`、`src/` 和 `public/`。包内不得有 `.env`、`certs/`、`ssl/`、`node_modules/` 或 `dist/`。

## 3. 上传并解压

把部署包上传到服务器。以下示例假定包已放在服务器当前目录：

```bash
mkdir -p "$HOME/omisepay"
tar -xzf omisepay-deploy.tar.gz -C "$HOME/omisepay"
cd "$HOME/omisepay"
```

创建运行时目录：

```bash
mkdir -p data certs ssl
sudo chown -R 1000:1000 data
chmod 700 data certs ssl
```

OmisePay 容器以 UID `1000` 的 `node` 用户运行。`data/` 必须允许该用户写入。Nginx 容器以自身默认用户运行，并从只读挂载读取 `ssl/` 中的文件。

## 4. 配置域名和 TLS

打开 `nginx.conf`，把两个 `server_name pay.cyberjar.io;` 都改成你的域名。比如：

```bash
sed -i 's/pay.cyberjar.io/pay.example.com/g' nginx.conf
```

当前 Nginx 配置会读取 Cloudflare 的 `CF-Connecting-IP` 请求头，并只信任配置中的 Cloudflare IP 段。若你的域名没有经过 Cloudflare，请移除 `set_real_ip_from`、`real_ip_header` 和 `real_ip_recursive` 配置。若你使用其他代理，请改为信任该代理的 IP 段。部署前请从 [Cloudflare IP ranges](https://www.cloudflare.com/ips/) 核对 Cloudflare 地址段。

把证书文件复制到以下路径：

```text
ssl/fullchain.pem
ssl/privkey.pem
```

Nginx 配置要求证书文件名为 `fullchain.pem` 和 `privkey.pem`。检查文件存在：

```bash
ls -l ssl/fullchain.pem ssl/privkey.pem
```

如果文件缺失，Nginx 容器会退出，HTTPS 无法启动。不要把证书私钥放进部署包或 Git 仓库。

开放服务器 TCP 80 和 443 端口。若你使用云防火墙，也要在云服务商的安全组中开放这两个端口。

## 5. 填写 Omise 和邮件配置

从示例创建配置文件：

```bash
cp .env.example .env
chmod 600 .env
nano .env
```

填写 Omise 密钥和默认币种：

```dotenv
OMISE_PUBLIC_KEY=pkey_test_replace_with_your_key
OMISE_SECRET_KEY=skey_test_replace_with_your_key
OMISE_CURRENCY=sgd
```

先使用 `pkey_test_` 和 `skey_test_` 开头的测试密钥。确认完整付款流程正常后，再替换成 Live 密钥。

若要启用付款成功后的账单邮件，填写全部 SMTP 项：

```dotenv
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-smtp-user
SMTP_PASS=your-smtp-password
SMTP_FROM_EMAIL=billing@example.com
SMTP_FROM_NAME=OmisePay
```

端口 `465` 通常配 `SMTP_SECURE=true`。端口 `587` 通常配 `SMTP_SECURE=false`。所有 SMTP 值都通过格式检查后，付款成功邮件才会发送，并附上 PDF。SMTP 项留空时，付款功能照常运行，邮件功能保持关闭。

若启用 Omise webhook，设置 webhook 密钥：

```dotenv
OMISE_WEBHOOK_SECRET=replace_with_your_webhook_secret
```

在 Omise Dashboard 中把 webhook URL 指向：

```text
https://pay.example.com/api/webhooks/omise
```

若启用 Apple Pay，把 Apple Pay merchant identity 文件放在 `certs/` 下，并填写容器内路径：

```dotenv
APPLE_MERCHANT_ID=merchant.example
APPLE_MERCHANT_CERT_PATH=/app/certs/apcert.pem
APPLE_MERCHANT_KEY_PATH=/app/certs/apkey.pem
APPLE_DISPLAY_NAME=Example Store
APPLE_DOMAIN_NAME=pay.example.com
```

Apple Pay 的 merchant identity 文件由 Apple Pay 商户配置提供。不要把这些文件加入部署包。还要把 Apple 提供的域名验证文件放在 `public/.well-known/apple-developer-merchantid-domain-association`，然后重新制作并部署镜像。

## 6. 检查并启动服务

先检查 Compose 配置：

```bash
docker compose config --quiet
```

命令没有输出且退出码为 `0` 时，Compose 配置有效。若提示找不到 `.env`，请确认你已经复制 `.env.example` 并填写 `.env`。

构建应用镜像：

```bash
docker compose build --pull
```

Docker 会在构建阶段安装依赖并运行 `npm run build`。运行镜像只安装生产依赖，并包含 `public/fonts/` 与 `public/flags/`，以便服务端生成邮件 PDF。

启动服务：

```bash
docker compose up -d
```

检查服务状态和日志：

```bash
docker compose ps
docker compose logs --tail=100 omisepay nginx
```

两个服务都应显示 `Up`。日志不应包含 Nginx 证书读取错误、Waku 启动错误或无法写入 `/app/data` 的错误。

在服务器上检查应用响应：

```bash
curl -I http://127.0.0.1:3000/
curl -I https://pay.example.com/
```

第一条通过本机端口访问应用。第二条经过 Nginx 和 TLS。HTTPS 响应应返回 HTTP 状态码，例如 `200` 或正常的重定向码。浏览器打开 `https://pay.example.com` 后，应显示 OmisePay 页面。

## 7. 检查付款和邮件

先在 Omise 测试模式下完成一笔测试付款。使用 Omise Dashboard 确认 charge 状态为 `successful` 且 `paid` 为 `true`。

如果 SMTP 已完整配置，检查收件箱中的账单邮件。邮件应带有以发票号命名的 PDF 附件。PDF 应包含客户信息、发票号、实付金额和付款币种。

若未收到邮件，查看应用日志：

```bash
docker compose logs --tail=200 omisepay
```

SMTP 连接错误不会撤销付款。检查 SMTP 主机、端口、TLS 模式、账号、密码和发件人地址，再更新 `.env` 并重启服务：

```bash
docker compose up -d --force-recreate omisepay
```

## 8. 日常运维

查看运行状态：

```bash
docker compose ps
```

跟踪日志：

```bash
docker compose logs -f omisepay nginx
```

重启应用：

```bash
docker compose restart omisepay
```

停止服务：

```bash
docker compose down
```

`docker compose down` 不会删除 `data/`、`certs/`、`ssl/` 这些主机目录。不要运行 `docker compose down -v`，除非你明确要删除 Compose 管理的卷。

## 9. 更新和回滚

更新前记录当前镜像，作为回滚点：

```bash
docker image tag omisepay-sg:latest omisepay-sg:rollback
```

把新版部署包上传到服务器的临时目录，解压后将新文件复制到部署目录。保留服务器上的 `.env`、`certs/`、`ssl/` 和 `data/`。然后构建并重启：

```bash
docker compose build --pull
docker compose up -d
```

检查服务状态和日志。若新版本有问题，把旧镜像重新标记为当前镜像并启动：

```bash
docker image tag omisepay-sg:rollback omisepay-sg:latest
docker compose up -d --no-build
```

确认回滚后，再检查日志和付款页面。不要在回滚过程中删除 `data/`。

## 10. 备份和恢复

`data/charge-store.json` 保存支付查询记录、客户邮箱和邮件发送状态。备份文件包含客户信息。

备份前先停止应用，避免文件正在写入。备份支付记录、环境配置和证书：

```bash
tar -czf "omisepay-backup-$(date +%F).tar.gz" data .env certs ssl
chmod 600 omisepay-backup-*.tar.gz
```

该备份包含密钥和私钥。把它保存在受限目录或加密存储中，不要公开上传。

恢复前先停止服务：

```bash
docker compose down
```

把备份解压到部署目录，再修复数据目录权限：

```bash
tar -xzf omisepay-backup-YYYY-MM-DD.tar.gz -C .
sudo chown -R 1000:1000 data
chmod 600 .env
docker compose up -d
```

## 常见问题

### Nginx 容器持续重启

检查 `nginx.conf` 的域名是否与证书域名相符。确认 `ssl/fullchain.pem` 和 `ssl/privkey.pem` 存在，并且容器可以读取它们。

### 页面显示 Omise 密钥未配置

检查 `.env` 中的变量名是否正确。然后运行 `docker compose up -d --force-recreate omisepay`。

### Apple Pay merchant validation 失败

确认 `APPLE_MERCHANT_ID`、证书路径、私钥路径和 `APPLE_DOMAIN_NAME`。确认 Apple 域名验证文件能通过 `https://pay.example.com/.well-known/apple-developer-merchantid-domain-association` 访问。

### 账单邮件没有发送

SMTP 配置只要缺少一个必填项就会关闭邮件功能。检查全部 SMTP 项和应用日志。确认发件地址获 SMTP 服务商授权。
