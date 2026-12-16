FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-dejavu-core \
    fonts-font-awesome \
    fonts-inconsolata \
    fonts-roboto-unhinted \
    gsfonts \
    libjs-underscore \
    postgresql-client \
    python3 \
    python3-asn1crypto \
    python3-babel \
    python3-cbor2 \
    python3-chardet \
    python3-cryptography \
    python3-dateutil \
    python3-docutils \
    python3-freezegun \
    python3-geoip2 \
    python3-gevent \
    python3-greenlet \
    python3-idna \
    python3-jinja2 \
    python3-ldap \
    python3-libsass \
    python3-lxml \
    python3-lxml-html-clean \
    python3-magic \
    python3-markupsafe \
    python3-num2words \
    python3-ofxparse \
    python3-openpyxl \
    python3-openssl \
    python3-passlib \
    python3-pil \
    python3-polib \
    python3-psutil \
    python3-psycopg2 \
    python3-pypdf2 \
    python3-qrcode \
    python3-renderpm \
    python3-reportlab \
    python3-requests \
    python3-rjsmin \
    python3-setuptools \
    python3-stdnum \
    python3-tz \
    python3-urllib3 \
    python3-vobject \
    python3-werkzeug \
    python3-xlrd \
    python3-xlsxwriter \
    python3-xlwt \
    python3-zeep \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -d /var/lib/odoo -s /bin/bash odoo \
    && mkdir -p /etc/odoo /opt/odoo \
    && chown -R odoo:odoo /var/lib/odoo /etc/odoo

USER odoo
WORKDIR /opt/odoo

EXPOSE 8069 8072

CMD ["python3", "/opt/odoo/odoo-bin", "-c", "/etc/odoo/odoo.conf"]
