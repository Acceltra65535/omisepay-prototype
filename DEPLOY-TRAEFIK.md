# 在现有 Traefik 上部署 OmisePay

本教程按你已部署的 Matrix Traefik 配置编写。Traefik 继续占用宿主机 80 和 443。OmisePay 不发布宿主机端口，通过 Docker 网络 `traefik` 接收流量。

你的 Traefik 使用 `web` 和 `web-secure` 两个 entrypoint，Docker provider 已启用，file provider 从 `/config/provider.yml` 读取证书。没有 ACME resolver，所以 OmisePay 使用单独的 TLS 证书。

## 1. 准备 OmisePay 文件

把部署包解压到服务器上的项目目录。首次部署时创建 `.env`：

```sh
cp .env.example .env
```

如果服务器上已有 `.env`，保留它并补充部署值。部署包不包含 `.env`、`certs/` 或 `ssl/`。

在 `.env` 中填写 OmisePay 的支付、SMTP 等配置，以及你的支付域名：

```dotenv
OMISEPAY_DOMAIN=pay.example.com
TRAEFIK_NETWORK=traefik
TRAEFIK_HTTP_ENTRYPOINT=web
TRAEFIK_HTTPS_ENTRYPOINT=web-secure
APPLE_MERCHANT_CERT_PATH=/app/certs/apcert.pem
APPLE_MERCHANT_KEY_PATH=/app/certs/apkey.pem
```

把 `pay.example.com` 换成实际域名。确认该域名的 DNS 指向服务器，并允许公网访问 TCP 80 和 443。

## 2. 给 OmisePay 配置独立 TLS 证书

不要替换 Matrix 目前使用的 `/ssl/cert.pem` 和 `/ssl/privkey.key`。把 OmisePay 的完整链证书和私钥放到服务器上的 OmisePay 部署目录：

```text
ssl/omisepay/fullchain.pem
ssl/omisepay/privkey.pem
```

证书必须包含 `.env` 里的 `OMISEPAY_DOMAIN`。私钥必须与证书匹配。

在 Traefik Compose 配置中，把这个目录只读挂载到 Traefik 容器。将示例源路径换成服务器上 OmisePay 项目的实际路径，并保留 Traefik 原有挂载：

```yaml
services:
  traefik:
    volumes:
      - /path/to/omisepay/ssl/omisepay:/ssl/omisepay:ro
```

然后编辑 Traefik 的 `/config/provider.yml`。把 OmisePay 证书追加到现有 `tls.certificates` 列表，保留 Matrix 证书、默认证书和其他配置：

```yaml
tls:
  certificates:
    - certFile: /ssl/cert.pem
      keyFile: /ssl/privkey.key
    - certFile: /ssl/omisepay/fullchain.pem
      keyFile: /ssl/omisepay/privkey.pem
```

file provider 默认会监视动态配置文件变更。若你改了 Traefik 的 Compose 挂载，需要按 Traefik 原有流程重建 Traefik 容器。只改 `provider.yml` 时，查看 Traefik 日志确认配置已加载。[Traefik file provider 文档](https://doc.traefik.io/traefik/providers/file/)

## 3. 安装 Apple Pay 证书

Apple Pay merchant identity 证书与网站 TLS 证书用途不同。OmisePay 容器从部署目录的 `certs/` 读取 Apple Pay 文件。

先在服务器的 OmisePay 项目目录创建目录：

```sh
mkdir -p certs
```

从保存证书的机器安全复制这两个文件。将示例主机和目录替换成实际值：

```sh
scp certs/apcert.pem certs/apkey.pem <user>@<server>:/path/to/omisepay/certs/
```

容器以 UID 1000 运行。设置目录和文件权限：

```sh
sudo chown 1000:1000 certs certs/apcert.pem certs/apkey.pem
sudo chmod 700 certs
sudo chmod 644 certs/apcert.pem
sudo chmod 600 certs/apkey.pem
```

## 4. 启动并检查

在 OmisePay 项目目录运行：

```sh
docker compose -f docker-compose.traefik.yml config --quiet
docker compose -f docker-compose.traefik.yml up -d --build
docker compose -f docker-compose.traefik.yml ps
```

确认容器能读取 Apple Pay 证书，并查看应用日志：

```sh
docker compose -f docker-compose.traefik.yml exec omisepay ls -l /app/certs/apcert.pem /app/certs/apkey.pem
docker compose -f docker-compose.traefik.yml logs --tail=100 omisepay
```

再检查 HTTP 跳转和 HTTPS 响应：

```sh
curl -I http://pay.example.com
curl -I https://pay.example.com
```

HTTP 应跳转到 HTTPS。HTTPS 应返回 OmisePay 页面。替换成你的实际域名，再完成一次 Apple Pay 支付测试。

## 常见问题

- **Apple Pay 报找不到 `apcert.pem`：** 确认服务器 OmisePay 目录下存在 `certs/apcert.pem` 和 `certs/apkey.pem`。部署包不会带入这两个文件。
- **Apple Pay 报 `Permission denied`：** 确认 `certs/` 目录归 UID 1000 所有且权限为 `700`，私钥归 UID 1000 所有且权限为 `600`。
- **Traefik 返回 404：** 检查域名、`TRAEFIK_NETWORK=traefik` 和 `Host` 路由标签。Traefik 的 Docker provider 只暴露带有 `traefik.enable=true` 标签的容器。[Docker provider 文档](https://doc.traefik.io/traefik/reference/install-configuration/providers/docker/)
- **Traefik 返回 502：** 确认 OmisePay 正常运行，并监听容器内的 `3000` 端口。不要给 OmisePay 增加宿主机 `80` 或 `443` 端口映射。
- **证书不匹配：** 检查证书 SAN 是否包含 `OMISEPAY_DOMAIN`，并确认 `/config/provider.yml` 中的容器内证书路径与 volume 挂载一致。

## 更新 OmisePay，保留现有配置

这个流程把新版本解压到新目录。它继续使用线上原有的 `.env`、Compose 文件、Apple Pay 证书、支付数据和 Traefik。OmisePay 容器重建时会有短暂中断，Traefik 不会重启。

### 1. 上传并检查新包

把新的 `omisepay-deploy-3ds-20261224.tar.gz` 上传到服务器。将示例路径改成当前 OmisePay 部署目录和上传位置：

```sh
APP_DIR=/path/to/current/omisepay
PACKAGE=/path/to/omisepay-deploy-3ds-20261224.tar.gz
STAGE_DIR="$HOME/omisepay-release-20261224"
mkdir -p "$STAGE_DIR"
tar -xzf "$PACKAGE" -C "$STAGE_DIR"
```

检查解包内容没有运行配置或证书：

```sh
find "$STAGE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort
find "$STAGE_DIR" -maxdepth 1 -type d -printf '%f\n' | sort
```

新目录里不应有 `.env`、`certs/`、`ssl/` 或 `data/`。不要把这些目录从线上部署目录复制或移动到新目录。

### 2. 检查线上 Compose 并保留旧镜像

```sh
cd "$APP_DIR"
docker compose -f docker-compose.traefik.yml config --quiet
IMAGE_NAME="$(docker compose -f docker-compose.traefik.yml config --images | head -n 1)"
OLD_IMAGE_ID="$(docker inspect --format='{{.Image}}' omisepay-sg)"
ROLLBACK_IMAGE="${IMAGE_NAME%:*}:rollback-20261224"
docker image tag "$OLD_IMAGE_ID" "$ROLLBACK_IMAGE"
printf 'Current image: %s\nRollback image: %s\n' "$IMAGE_NAME" "$ROLLBACK_IMAGE"
```

这一步只给当前镜像增加回滚标签。它不会改动容器、配置或数据。

### 3. 用新包构建镜像

```sh
docker build -t "$IMAGE_NAME" -f "$STAGE_DIR/Dockerfile" "$STAGE_DIR"
```

构建失败时先停止。当前容器仍在运行，线上文件也没有变化。

### 4. 只重建 OmisePay 容器

```sh
docker compose -f docker-compose.traefik.yml up -d --no-build --force-recreate omisepay
```

这个命令读取 `$APP_DIR/docker-compose.traefik.yml` 和 `$APP_DIR/.env`，继续挂载原来的 `certs/` 与 `data/`。不要运行 `docker compose down`，不要加 `-v`，也不要重启 Traefik。

### 5. 验证新容器

```sh
docker compose -f docker-compose.traefik.yml ps
docker compose -f docker-compose.traefik.yml logs --tail=100 omisepay
docker compose -f docker-compose.traefik.yml exec omisepay ls -l /app/certs/apcert.pem /app/certs/apkey.pem
curl -I https://你的支付域名/
```

确认容器为运行状态，日志没有启动错误，Apple Pay 证书可读取，支付域名返回正常 HTTPS 响应。再用测试卡确认支付与 3DS 回跳流程。

### 回滚

如果新容器有问题，把旧镜像标签恢复，再按原 Compose 配置重建 OmisePay：

```sh
docker image tag "$ROLLBACK_IMAGE" "$IMAGE_NAME"
docker compose -f docker-compose.traefik.yml up -d --no-build --force-recreate omisepay
docker compose -f docker-compose.traefik.yml logs --tail=100 omisepay
```

停止 OmisePay 时只操作 OmisePay Compose 项目：

```sh
docker compose -f docker-compose.traefik.yml down
```

不要使用 `-v`。不要停止 Traefik。服务器上的 `.env`、`certs/`、`ssl/` 和 `data/` 目录需要单独保留。
