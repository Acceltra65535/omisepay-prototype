# OmisePay 部署到现有 Traefik

本教程适用于服务器已经运行 Traefik、并由 Traefik 占用宿主机 80 和 443 端口的情况。OmisePay 不发布宿主机端口；Traefik 和 OmisePay 通过一个已存在的 Docker 网络通信，Traefik 将 HTTPS 请求转发到 OmisePay 容器的 3000 端口。

现有 Nginx 部署方式仍可使用，参见 [DEPLOY.md](DEPLOY.md)。

## 1. 查清正在运行的 Traefik 配置

以下命令都在部署服务器上运行。先找出 Traefik 容器名：

```sh
docker ps --filter 'ancestor=traefik' --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
```

如果镜像名称没有包含 `traefik`，从 `docker ps` 输出中找到负责 80/443 的容器并记下名称。下文用 `traefik` 作为容器名示例，请替换成真实名称。

列出 Traefik 已连接的网络，并选一个 OmisePay 可以加入的代理网络：

```sh
docker inspect traefik --format '{{range $name, $net := .NetworkSettings.Networks}}{{println $name}}{{end}}'
docker network inspect <网络名> --format '{{.Name}} {{.Driver}} {{.Scope}}'
```

网络必须是当前 Docker daemon 中已存在的网络。Compose 中会将它声明为 `external: true`，因此 Compose 不会创建或删除它。优先使用 Traefik 当前连接、用于接入应用的网络。不要把数据库专用网络当作代理网络。

查看 Traefik 启动参数，确认 Docker provider 已启用，并找出 HTTP/HTTPS entrypoint 名称：

```sh
docker inspect traefik --format '{{json .Config.Cmd}}'
```

查找类似 `--providers.docker=true`、`--entrypoints.web.address=:80` 和 `--entrypoints.websecure.address=:443` 的参数。也可以检查 Traefik 的静态配置文件（例如 `traefik.yml`）中的 `providers.docker`、`entryPoints` 和 `certificatesResolvers`。Compose 启动的 Traefik 可用 `docker inspect traefik --format '{{json .Config.Labels}}'` 找到其 Compose 项目和配置线索。

若要确认是否配置了 ACME resolver，请检查静态配置中的 `certificatesResolvers`，或 inspect Traefik 的启动参数中是否存在 `--certificatesresolvers.<名称>...`。不要输出或分享包含 DNS provider token、邮箱密码、私钥等秘密的完整环境变量。只记录 resolver 的名称即可。Traefik 配置标签与 Compose 项目名也可能帮助你找到原始配置文件。

官方参考：[Traefik Docker provider](https://doc.traefik.io/traefik/reference/install-configuration/providers/docker/)、[Traefik entrypoints 与 TLS](https://doc.traefik.io/traefik/master/reference/install-configuration/entrypoints/)。

## 2. 准备 DNS 和部署文件

为要使用的域名（例如 `pay.example.com`）配置 DNS：

- `A` 记录指向服务器的公网 IPv4 地址。
- 只有服务器确实能通过公网 IPv6 到达时才配置 `AAAA` 记录；错误或过期的 `AAAA` 记录可能让部分客户端连到错误地址。
- 确认云防火墙和服务器防火墙允许入站 TCP 80、443。端口由现有 Traefik 接收，不要为 OmisePay 新开宿主机端口。

将 OmisePay 部署包解压到服务器上的项目目录。复制 `.env.example` 为 `.env`（若已有 `.env`，保留并编辑现有文件），至少填写原部署所需的 OmisePay、数据库和支付配置。增加或修改这些部署值：

```dotenv
OMISEPAY_DOMAIN=pay.example.com
TRAEFIK_NETWORK=traefik-public
TRAEFIK_HTTP_ENTRYPOINT=web
TRAEFIK_HTTPS_ENTRYPOINT=websecure
TRAEFIK_CERT_RESOLVER=letsencrypt
```

用第 1 步查到的实际值替换示例。`TRAEFIK_NETWORK` 是 Docker 网络名，不是 Compose 网络别名；entrypoint 和 resolver 名称必须与现有 Traefik 静态配置完全一致。不要把 `.env` 加入部署包或提交到版本库。

部署包不包含 `certs/` 或 `ssl/`。这两个目录可能保存私钥，必须通过你自己的安全方式放到服务器。

将应用数据目录设为运行应用的 UID 1000 可写：

```sh
mkdir -p data certs
sudo chown -R 1000:1000 data
```

`certs` 是现有应用配置需要的挂载目录。若部署包没有该目录，创建空目录即可；不要把 Traefik 的 ACME 文件放入 OmisePay 的 `certs` 目录。证书由 Traefik 终止 TLS。

## 3. 选择证书配置

### 使用你自己的 TLS 证书

如果证书和私钥放在服务器的 OmisePay 项目 `ssl/` 目录，Traefik 容器仍然不能直接读取它们。你必须把同一个宿主机目录挂载到 Traefik 容器，并让 Traefik 的 file provider 读取动态配置。OmisePay 的 Compose 文件不会改动现有 Traefik。

先把站点证书和对应私钥安全地复制到服务器。例如，证书文件可以是完整链文件，文件名和域名按你的实际情况替换：

```text
ssl/pay.example.com.fullchain.pem
ssl/pay.example.com.key
```

在 Traefik 的 Compose 项目中，把 `ssl/` 只读挂载到 Traefik 容器。下面假设证书目录在 Traefik Compose 项目目录中：

```yaml
services:
  traefik:
    volumes:
      - ./ssl:/etc/traefik/ssl:ro
      - ./dynamic:/etc/traefik/dynamic:ro
    command:
      - --providers.file.directory=/etc/traefik/dynamic
      - --providers.file.watch=true
```

如果现有 Traefik 已启用 file provider 或已有动态配置目录，不要重复添加参数或覆盖已有挂载。把证书挂载和下面的 TLS 配置合并到现有设置中。

在 Traefik Compose 项目的 `dynamic/tls.yml` 中配置证书路径。这里的路径是 Traefik 容器内的路径：

```yaml
tls:
  certificates:
    - certFile: /etc/traefik/ssl/pay.example.com.fullchain.pem
      keyFile: /etc/traefik/ssl/pay.example.com.key
```

检查证书包含 `OMISEPAY_DOMAIN` 对应的域名，且私钥与证书匹配。若修改了 Traefik 的静态配置或 Compose 挂载，按现有 Traefik 的维护流程重建 Traefik 容器；只新增动态 `tls.yml` 时，file provider 会监视目录并重新加载。不要删除 ACME 存储或覆盖其他动态配置。

使用自己的证书时，启动 OmisePay 只指定基础 Compose 文件，不要加 ACME override：

```sh
docker compose -f docker-compose.traefik.yml config --quiet
docker compose -f docker-compose.traefik.yml up -d --build
```

Traefik 通过 TLS 握手中的域名选择匹配证书。官方说明见 [Traefik file provider](https://doc.traefik.io/traefik/reference/dynamic-configuration/file/) 和 [Traefik TLS certificates](https://doc.traefik.io/traefik/reference/routing-configuration/http/tls/tls-certificates/)。

### Traefik 已配置 ACME resolver

若第 1 步确认有可用 resolver（例如 `letsencrypt`），启动时同时指定基础文件和 ACME override：

```sh
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml config --quiet
```

override 会给 HTTPS router 加上 `tls.certresolver` 标签。resolver 必须已在 Traefik 静态配置中定义；这个文件不会创建或修改 Traefik，也不会替它配置 DNS challenge、注册邮箱或 ACME 存储。

### Traefik 使用已有证书或默认 TLS 配置

如果证书由 Traefik 的静态配置、文件 provider 或默认 TLS store 提供，使用基础文件即可，不要叠加 ACME override：

```sh
docker compose -f docker-compose.traefik.yml config --quiet
```

HTTPS router 仍启用 TLS。证书内容和选择逻辑继续由现有 Traefik 配置负责。若 Traefik 只在 entrypoint 上配置了 ACME resolver，建议确认其路由是否继承预期设置；需要明确指定 resolver 时使用 ACME override。

Traefik 必须能持久保存 ACME 状态。检查现有 Traefik 的 `acme.json` 或其他证书存储是否映射到持久卷/宿主机路径；不要删除或覆盖它。相关说明见 [Traefik Docker routing](https://doc.traefik.io/traefik/reference/routing-configuration/other-providers/docker/) 和 [Docker Compose external networks](https://docs.docker.com/compose/how-tos/networking/)。

### 单独部署 Apple Pay 证书

Apple Pay merchant identity 证书用于 OmisePay 后端向 Apple 验证商户身份。它不是网站 HTTPS 证书，不要放到 Traefik 的 `ssl/` 目录或写入 `dynamic/tls.yml`。

部署包和 Docker 镜像都不包含 Apple Pay 证书。若要在服务器启用 Apple Pay，请通过安全渠道把 `apcert.pem` 和 `apkey.pem` 放入 OmisePay 项目的 `certs/` 目录，并限制私钥读取权限。Traefik Compose 部署会将该目录只读挂载到应用容器的 `/app/certs`。

在 OmisePay `.env` 中填写容器内路径：

```dotenv
APPLE_MERCHANT_CERT_PATH=/app/certs/apcert.pem
APPLE_MERCHANT_KEY_PATH=/app/certs/apkey.pem
```

如果不启用 Apple Pay，可以让 `certs/` 目录保持空白。

## 4. 如已有旧 OmisePay 服务，先只停它

如果这台服务器上已经有旧版 OmisePay/Nginx Compose 项目，进入它原来的目录和 Compose 项目上下文，仅停止并移除 OmisePay 服务容器：

```sh
docker compose stop omisepay
docker compose rm -f omisepay
```

如果旧服务名不同，用旧 Compose 文件中的服务名替换 `omisepay`。不要运行 `docker compose down`，也不要停止、删除或重建 Traefik。保留 `data` 和 `.env`。若旧 OmisePay 仍占用容器名 `omisepay-sg`，移除旧应用容器后再启动新配置。

## 5. 验证配置并启动

在 OmisePay 项目目录运行。下列命令中的 Compose 文件参数必须保持相同：

**ACME resolver：**

```sh
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml config --quiet
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml build
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml up -d
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml ps
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml logs --tail=100 -f omisepay
```

按 `Ctrl+C` 退出日志跟随，不会停止容器。

**已有证书/default TLS：**

```sh
docker compose -f docker-compose.traefik.yml config --quiet
docker compose -f docker-compose.traefik.yml build
docker compose -f docker-compose.traefik.yml up -d
docker compose -f docker-compose.traefik.yml ps
docker compose -f docker-compose.traefik.yml logs --tail=100 -f omisepay
```

确认 OmisePay 容器连入了和 Traefik 相同的网络：

```sh
docker inspect omisepay-sg --format '{{range $name, $net := .NetworkSettings.Networks}}{{println $name}}{{end}}'
```

检查 HTTP 跳转和 HTTPS 响应：

```sh
curl -I http://pay.example.com
curl -I https://pay.example.com
```

第一条应返回指向 HTTPS 的重定向（通常是 301/308）；第二条应返回应用响应。替换成实际域名。OmisePay 容器没有宿主机 `ports` 映射是预期行为；Traefik 通过 Docker 网络访问 `3000`。

Compose 文件中设置了 `traefik.enable=true`、Host router 规则、HTTP 到 HTTPS 跳转、HTTPS/TLS、明确的后端容器端口 `3000`，并通过 `traefik.docker.network` 选择共享网络。官方参考：[Docker provider labels](https://doc.traefik.io/traefik/reference/install-configuration/providers/docker/)。

## 6. 常见问题

- **Traefik 返回 404：** 检查 Docker provider 是否启用、`TRAEFIK_NETWORK` 是否正确、Traefik 与 OmisePay 是否共享该网络、DNS 是否指向此 Traefik，以及 entrypoint 和 Host 域名是否完全匹配。查看 Traefik 日志和 `docker compose ... logs omisepay`。
- **Traefik 返回 502/504：** 检查 OmisePay 是否健康并监听容器内 3000，两个容器是否在共享网络，以及路由标签 `loadbalancer.server.port` 是否为 `3000`。不要把宿主机端口写到该标签。
- **证书错误或 ACME 未签发：** 检查 A/AAAA 记录和公网 80/443 可达性；确认选用了正确 resolver 名称、其配置和 ACME 存储持久化。ACME 证书颁发可能需要一段时间。DNS challenge 还要求现有 Traefik 配置好 DNS provider 凭据。
- **`network ... declared as external, but could not be found`：** `TRAEFIK_NETWORK` 拼写与 `docker network ls` 不一致，或选错 Docker daemon。不要删掉 `external: true` 来掩盖问题；先确认 Traefik 网络。
- **容器名冲突：** 只停止/移除旧 OmisePay 容器，再启动本 Compose 项目。不要触碰 Traefik。

## 7. 更新和回滚

更新 OmisePay 镜像后，使用启动时同一组 Compose 文件重新构建并启动，例如：

```sh
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml up -d --build
```

不使用 ACME override 时省略第二个 `-f`。回滚时进入 OmisePay 项目目录，只停止并移除 OmisePay 服务：

```sh
docker compose -f docker-compose.traefik.yml -f docker-compose.traefik-acme.yml down
```

同样按启动时情况省略或保留 ACME 文件。此 Compose 项目只包含 OmisePay，不会停止 Traefik；不要添加 `-v`，这样 `data` 数据卷映射和 Traefik 的证书存储都不会被清除。若要恢复旧 Nginx 版本，按 [DEPLOY.md](DEPLOY.md) 在其原目录重新启动旧 OmisePay 服务，并避免同时运行两个争用相同数据目录的应用容器。
