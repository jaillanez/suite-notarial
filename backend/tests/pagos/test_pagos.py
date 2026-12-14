"""Comprobantes y conciliación: adjuntar no es pagar; solo Tesorería confirma (regla PAGO)."""

from decimal import Decimal
from typing import Any

import anyio
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.audit import AuditSecurityLog
from app.common.money import to_money
from app.core.config import get_settings
from app.modules.pagos import service as pagos_service
from app.modules.pagos.models import Comprobante, Conciliacion
from app.modules.pagos.storage import upload_root
from app.modules.reportes.catalogo import REPORTES
from tests.conftest import FakeMailer
from tests.ddjj.conftest import HOY, Escenario, escritura
from tests.iam.factories import make_user
from tests.iam.test_rbac import login
from tests.pagos.conftest import PDF, adjuntar, png


async def _eventos(db_session: AsyncSession) -> list[str]:
    return list(
        (
            await db_session.scalars(
                select(AuditSecurityLog.event_type).order_by(AuditSecurityLog.event_timestamp)
            )
        ).all()
    )


async def test_adjuntar_no_es_pagar(
    notario: AsyncClient, boleta: dict[str, Any], db_session: AsyncSession
) -> None:
    response = await adjuntar(notario, boleta, contenido=png(), nombre="foto.png", tipo="image/png")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["estado"] == "PENDIENTE_REVISION"
    assert body["boleta"]["estado"] == "PENDIENTE"
    assert body["mime_type"] == "image/png"
    assert body["diferencia"] == "0.00"
    guardado = await db_session.scalar(select(Comprobante))
    assert guardado is not None
    ruta = upload_root(get_settings()) / guardado.archivo
    assert ruta.is_file()
    assert ruta.name.endswith(".png") and "foto" not in ruta.name
    assert oct(ruta.stat().st_mode & 0o777) == "0o600"
    assert "COMPROBANTE_ADJUNTADO" in await _eventos(db_session)
    detalle = (await notario.get(f"/api/v1/ddjj/declaraciones/{boleta['ddjj_id']}")).json()
    (suya,) = [b for b in detalle["boletas"] if b["id"] == boleta["id"]]
    assert suya["estado"] == "PENDIENTE"
    assert suya["comprobante"]["estado"] == "PENDIENTE_REVISION"
    # La del adscripto sigue sin comprobante: cada escribano paga la suya.
    (otra,) = [b for b in detalle["boletas"] if b["id"] != boleta["id"]]
    assert otra["escribano"]["cargo"] == "ADSCRIPTO"
    assert otra["comprobante"] is None


@pytest.mark.parametrize(
    ("contenido", "nombre", "tipo"),
    [
        (b"#!/bin/sh\nrm -rf /\n", "comprobante.pdf", "application/pdf"),
        (b"MZ\x90\x00\x03\x00\x00\x00\x04\x00", "comprobante.jpg", "image/jpeg"),
        (b"<?php system($_GET['c']); ?>", "comprobante.png", "image/png"),
        (b"<html><script>alert(1)</script></html>", "comprobante.pdf", "application/pdf"),
    ],
)
async def test_extension_falsa_rechazada(
    notario: AsyncClient,
    boleta: dict[str, Any],
    db_session: AsyncSession,
    contenido: bytes,
    nombre: str,
    tipo: str,
) -> None:
    antes = set(upload_root(get_settings()).rglob("*"))

    response = await adjuntar(notario, boleta, contenido=contenido, nombre=nombre, tipo=tipo)

    assert response.status_code == 415
    assert response.headers["content-type"] == "application/problem+json"
    assert await db_session.scalar(select(Comprobante)) is None
    assert set(upload_root(get_settings()).rglob("*")) == antes


async def test_tamano_y_archivo_vacio(notario: AsyncClient, boleta: dict[str, Any]) -> None:
    grande = PDF + b"0" * (10 * 1024 * 1024)

    assert (await adjuntar(notario, boleta, contenido=grande)).status_code == 413
    assert (await adjuntar(notario, boleta, contenido=b"")).status_code == 422


async def test_validaciones_de_carga(notario: AsyncClient, boleta: dict[str, Any]) -> None:
    futura = await adjuntar(notario, boleta, fecha="2026-10-24")
    anterior = await adjuntar(notario, boleta, fecha="2026-10-01")
    ok = await adjuntar(notario, boleta)
    otra = await adjuntar(notario, boleta)

    assert futura.status_code == 422
    assert anterior.status_code == 422
    assert ok.status_code == 201
    assert otra.status_code == 409  # ya hay uno en revisión


async def test_tesoreria_confirma_el_pago(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    db_session: AsyncSession,
    mailer: FakeMailer,
) -> None:
    comprobante = (await adjuntar(notario, boleta)).json()
    mesa = (await tesoreria.get("/api/v1/pagos/comprobantes")).json()
    url = f"/api/v1/pagos/comprobantes/{comprobante['id']}/aprobar"

    distinto = await tesoreria.post(
        url, json={"importe_confirmado": "1000.00", "fecha_acreditacion": "2026-10-23"}
    )
    response = await tesoreria.post(
        url,
        json={
            "importe_confirmado": boleta["total_a_pagar"],
            "fecha_acreditacion": "2026-10-23",
            "identificador_extracto": "EXT-2026-10-23-0042",
        },
    )

    assert [c["id"] for c in mesa["items"]] == [comprobante["id"]]
    assert distinto.status_code == 422
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["estado"] == "APROBADO"
    assert body["boleta"]["estado"] == "PAGADA"
    assert body["conciliacion"]["resultado"] == "APROBADO"
    assert body["conciliacion"]["importe_confirmado"] == boleta["total_a_pagar"]
    asiento = await db_session.scalar(select(Conciliacion))
    assert asiento is not None and asiento.identificador_extracto == "EXT-2026-10-23-0042"
    eventos = await _eventos(db_session)
    assert "COMPROBANTE_APROBADO" in eventos and "BOLETA_PAGADA" in eventos
    assert mailer.sent[-1].subject == f"Pago confirmado · Boleta N° {boleta['numero']}"
    verificacion = (
        await notario.get(f"/api/v1/boletas/verificar/{boleta['codigo_verificacion']}")
    ).json()
    assert verificacion["estado"] == "PAGADA"
    # Ya paga: no admite otro comprobante ni otra boleta.
    assert (await adjuntar(notario, boleta)).status_code == 409
    nueva = await notario.post(
        f"/api/v1/ddjj/declaraciones/{boleta['ddjj_id']}/boletas",
        json={"fecha_pago": "2026-10-30"},
    )
    assert nueva.status_code == 409


async def test_rechazo_con_motivo_avisa_al_escribano(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    mailer: FakeMailer,
) -> None:
    comprobante = (await adjuntar(notario, boleta, importe="1000.00")).json()
    url = f"/api/v1/pagos/comprobantes/{comprobante['id']}/rechazar"

    sin_motivo = await tesoreria.post(url, json={"motivo": "no"})
    response = await tesoreria.post(url, json={"motivo": "El importe no coincide con la boleta."})

    esperado = Decimal("1000.00") - Decimal(boleta["total_a_pagar"])
    assert comprobante["diferencia"] == f"{esperado:.2f}"
    assert sin_motivo.status_code == 422
    assert response.status_code == 200
    body = response.json()
    assert body["estado"] == "RECHAZADO"
    assert body["boleta"]["estado"] == "PENDIENTE"
    assert body["motivo_rechazo"] == "El importe no coincide con la boleta."
    mail = mailer.sent[-1]
    assert "El importe no coincide con la boleta." in mail.text
    assert f"https://suite.cajanotarial-sj.test/ddjj/{boleta['ddjj_id']}" in mail.text
    # El escribano no ve el correo de quien rechazó.
    visto = (await notario.get(f"/api/v1/pagos/comprobantes/{comprobante['id']}")).json()
    assert visto["conciliacion"]["operador"] == "Tesorería"
    # Puede adjuntar uno nuevo; uno ya revisado no se vuelve a revisar.
    assert (await adjuntar(notario, boleta)).status_code == 201
    assert (await tesoreria.post(url, json={"motivo": "Segundo intento"})).status_code == 409


async def test_acreditacion_fuera_de_plazo_exige_constancia(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import timedelta

    comprobante = (await adjuntar(notario, boleta)).json()
    # La boleta vale hasta el vencimiento (28/10): el 29 ya es fuera de plazo.
    monkeypatch.setattr(pagos_service, "today_local", lambda: HOY + timedelta(days=7))
    url = f"/api/v1/pagos/comprobantes/{comprobante['id']}/aprobar"
    datos = {"importe_confirmado": boleta["total_a_pagar"], "fecha_acreditacion": "2026-10-29"}

    sin_constancia = await tesoreria.post(url, json=datos)
    antes_de_transferir = await tesoreria.post(
        url, json={**datos, "fecha_acreditacion": "2026-10-22"}
    )
    con_constancia = await tesoreria.post(
        url, json={**datos, "observaciones": "Transferencia acreditada con demora bancaria."}
    )

    assert sin_constancia.status_code == 422
    assert antes_de_transferir.status_code == 422
    assert con_constancia.status_code == 200


async def test_permisos(
    notario: AsyncClient,
    staff: AsyncClient,
    client: AsyncClient,
    boleta: dict[str, Any],
    db_session: AsyncSession,
) -> None:
    comprobante = (await adjuntar(notario, boleta)).json()
    aprobar = f"/api/v1/pagos/comprobantes/{comprobante['id']}/aprobar"
    datos = {"importe_confirmado": boleta["total_a_pagar"], "fecha_acreditacion": "2026-10-23"}
    otro = await make_user(db_session)
    await login(client, otro)

    assert (await notario.post(aprobar, json=datos)).status_code == 403
    assert (await staff.post(aprobar, json=datos)).status_code == 403  # la Caja no concilia
    assert (await notario.get("/api/v1/pagos/comprobantes")).status_code == 403
    # Un escribano ajeno no ve ni adjunta.
    assert (await client.get(f"/api/v1/pagos/comprobantes/{comprobante['id']}")).status_code == 404
    archivo = await client.get(f"/api/v1/pagos/comprobantes/{comprobante['id']}/archivo")
    assert archivo.status_code == 404
    assert (await adjuntar(client, boleta)).status_code == 404


async def test_mientras_se_revisa_no_se_cambia_la_boleta(
    notario: AsyncClient, boleta: dict[str, Any]
) -> None:
    await adjuntar(notario, boleta)
    ddjj = boleta["ddjj_id"]

    nueva = await notario.post(
        f"/api/v1/ddjj/declaraciones/{ddjj}/boletas", json={"fecha_pago": "2026-10-30"}
    )
    rectificar = await notario.post(f"/api/v1/ddjj/declaraciones/{ddjj}/rectificar")

    assert nueva.status_code == 409
    assert rectificar.status_code == 409


async def test_archivo_servido_y_alterado(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    db_session: AsyncSession,
) -> None:
    comprobante = (await adjuntar(notario, boleta)).json()
    url = f"/api/v1/pagos/comprobantes/{comprobante['id']}/archivo"

    ok = await tesoreria.get(url)
    guardado = await db_session.scalar(select(Comprobante))
    assert guardado is not None
    ruta = anyio.Path(upload_root(get_settings()) / guardado.archivo)
    await ruta.write_bytes(PDF + b"% alterado\n")
    alterado = await tesoreria.get(url)

    assert ok.status_code == 200
    assert ok.content == PDF
    assert ok.headers["content-type"] == "application/pdf"
    assert ok.headers["x-content-type-options"] == "nosniff"
    assert "transferencia" not in ok.headers["content-disposition"]
    assert alterado.status_code == 409
    critico = await db_session.scalar(
        select(AuditSecurityLog).where(AuditSecurityLog.event_type == "COMPROBANTE_ALTERADO")
    )
    assert critico is not None and critico.severity == "CRITICAL"


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE ddjj_boletas SET estado = 'PAGADA'",
        "UPDATE pagos_comprobantes SET importe_declarado = 1",
        "DELETE FROM pagos_comprobantes",
        "TRUNCATE pagos_comprobantes CASCADE",
    ],
)
async def test_reglas_en_la_base(
    notario: AsyncClient,
    boleta: dict[str, Any],
    db_session: AsyncSession,
    statement: str,
) -> None:
    await adjuntar(notario, boleta)

    with pytest.raises(
        DBAPIError,
        match=r"ajustes aprobados cubre el total|no se modifica|permission denied|no permitido",
    ):
        async with db_session.begin_nested():
            await db_session.execute(text(statement))


async def test_un_asiento_no_se_modifica(
    notario: AsyncClient, tesoreria: AsyncClient, boleta: dict[str, Any], db_session: AsyncSession
) -> None:
    comprobante = (await adjuntar(notario, boleta)).json()
    await tesoreria.post(
        f"/api/v1/pagos/comprobantes/{comprobante['id']}/rechazar",
        json={"motivo": "Comprobante ilegible."},
    )

    for statement in (
        "UPDATE pagos_conciliaciones SET observaciones = 'x'",
        "DELETE FROM pagos_conciliaciones",
        "UPDATE pagos_comprobantes SET estado = 'APROBADO', motivo_rechazo = NULL",
    ):
        with pytest.raises(DBAPIError, match=r"permission denied|no se modifica"):
            async with db_session.begin_nested():
                await db_session.execute(text(statement))


async def _pagar(notario: AsyncClient, tesoreria: AsyncClient, boleta: dict[str, Any]) -> None:
    comprobante = (await adjuntar(notario, boleta)).json()
    aprobado = await tesoreria.post(
        f"/api/v1/pagos/comprobantes/{comprobante['id']}/aprobar",
        json={"importe_confirmado": boleta["total_a_pagar"], "fecha_acreditacion": "2026-10-23"},
    )
    assert aprobado.status_code == 200, aprobado.text


async def _rectificar(
    notario: AsyncClient, ddjj_id: str, acto: dict[str, Any] | None = None
) -> dict[str, Any]:
    response = await notario.post(f"/api/v1/ddjj/declaraciones/{ddjj_id}/rectificar")
    assert response.status_code == 201, response.text
    rect: dict[str, Any] = response.json()
    if acto is not None:
        nuevo = await notario.post(f"/api/v1/ddjj/declaraciones/{rect['id']}/actos", json=acto)
        assert nuevo.status_code == 201, nuevo.text
    return rect


async def _presentar(notario: AsyncClient, ddjj_id: str, fecha: str = "2026-10-23") -> Any:
    return await notario.post(
        f"/api/v1/ddjj/declaraciones/{ddjj_id}/presentar", json={"fecha_pago": fecha}
    )


def _de(boletas: list[dict[str, Any]], escribano_id: object) -> dict[str, Any]:
    (suya,) = [b for b in boletas if b["escribano"]["id"] == str(escribano_id)]
    return suya


async def test_la_rectificativa_cobra_la_diferencia_con_lo_pagado(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    escenario: Escenario,
    db_session: AsyncSession,
) -> None:
    """Un comprobante en revisión no es un pago: espera. Confirmado, el titular paga solo la
    diferencia, con mora desde el vencimiento original sobre ella (Caja); el adscripto, que no
    había pagado, recibe la suya entera."""
    original = f"/api/v1/ddjj/declaraciones/{boleta['ddjj_id']}"
    rect = await _rectificar(
        notario, boleta["ddjj_id"], escritura(escenario.titular, 2, "50000000.00")
    )
    liquidacion = f"/api/v1/ddjj/declaraciones/{rect['id']}/liquidacion"
    comprobante = (await adjuntar(notario, boleta)).json()

    en_revision = await _presentar(notario, rect["id"])
    sin_confirmar = (await notario.get(liquidacion)).json()
    aprobado = await tesoreria.post(
        f"/api/v1/pagos/comprobantes/{comprobante['id']}/aprobar",
        json={"importe_confirmado": boleta["total_a_pagar"], "fecha_acreditacion": "2026-10-23"},
    )

    assert en_revision.status_code == 409
    assert "revisión" in en_revision.json()["detail"]
    assert _de(sin_confirmar["boletas"], escenario.titular.id)["pagado_a_cuenta"] == "0.00"
    assert aprobado.status_code == 200, aprobado.text

    previa = (await notario.get(liquidacion, params={"fecha_pago": "2026-11-09"})).json()
    response = await _presentar(notario, rect["id"], "2026-11-09")
    assert response.status_code == 201, response.text
    titular = _de(response.json(), escenario.titular.id)
    adscripto = _de(response.json(), escenario.adscripto.id)
    tasa = Decimal(titular["tramos_mora"][0]["tasa"])
    assert titular["tramos_mora"][0]["periodo_tasa"] == "MENSUAL"

    pagado = Decimal(boleta["total_en_termino"])
    diferencia = Decimal(titular["total_en_termino"]) - pagado
    interes = to_money(diferencia * tasa / 100 / 30 * 12)  # del 28/10 al 09/11
    assert diferencia > 0
    assert Decimal(titular["pagado_a_cuenta"]) == pagado
    assert titular["dias_mora"] == 12
    assert Decimal(titular["interes_mora"]) == interes
    assert Decimal(titular["total_a_pagar"]) == diferencia + interes
    assert adscripto["pagado_a_cuenta"] == "0.00"
    de_la_previa = _de(previa["boletas"], escenario.titular.id)
    assert de_la_previa["total_a_pagar"] == titular["total_a_pagar"]
    # La original conserva su pago; solo se anuló la pendiente del adscripto.
    vieja = (await notario.get(original)).json()
    assert vieja["estado"] == "RECTIFICADA"
    assert _de(vieja["boletas"], escenario.titular.id)["estado"] == "PAGADA"
    assert _de(vieja["boletas"], escenario.adscripto.id)["estado"] == "ANULADA"

    # Reemitir para otra fecha conserva el descuento.
    otra = await notario.post(
        f"/api/v1/ddjj/declaraciones/{rect['id']}/boletas",
        json={"fecha_pago": "2026-10-26", "escribano_id": str(escenario.titular.id)},
    )
    assert otra.status_code == 201, otra.text
    assert Decimal(otra.json()["pagado_a_cuenta"]) == pagado
    assert Decimal(otra.json()["total_a_pagar"]) == diferencia
    # El PDF sale íntegro con el descuento y la base no deja tocarlo.
    pdf = await notario.get(f"/api/v1/ddjj/boletas/{otra.json()['id']}/pdf")
    assert pdf.status_code == 200, pdf.text
    planilla = await notario.get(f"/api/v1/ddjj/declaraciones/{rect['id']}/pdf")
    assert planilla.status_code == 200, planilla.text
    with pytest.raises(DBAPIError, match="lo descontado en una boleta"):
        async with db_session.begin_nested():
            await db_session.execute(
                text(
                    "UPDATE ddjj_boletas SET pagado_a_cuenta = pagado_a_cuenta - 1, "
                    "total_a_pagar = total_a_pagar + 1 WHERE id = :id"
                ),
                {"id": otra.json()["id"]},
            )


async def test_segunda_rectificativa_descuenta_todo_lo_pagado(
    notario: AsyncClient, tesoreria: AsyncClient, boleta: dict[str, Any], escenario: Escenario
) -> None:
    await _pagar(notario, tesoreria, boleta)
    primera = await _rectificar(
        notario, boleta["ddjj_id"], escritura(escenario.titular, 2, "50000000.00")
    )
    diferencia = _de((await _presentar(notario, primera["id"])).json(), escenario.titular.id)
    await _pagar(notario, tesoreria, diferencia)
    segunda = await _rectificar(
        notario, primera["id"], escritura(escenario.titular, 3, "10000000.00")
    )
    ultima = _de((await _presentar(notario, segunda["id"])).json(), escenario.titular.id)

    pagado = Decimal(boleta["total_a_pagar"]) + Decimal(diferencia["total_a_pagar"])
    assert Decimal(ultima["pagado_a_cuenta"]) == pagado
    assert Decimal(ultima["total_a_pagar"]) == Decimal(ultima["total_en_termino"]) - pagado


async def test_rectificativa_sin_diferencia_no_emite_otra_boleta(
    notario: AsyncClient, tesoreria: AsyncClient, boleta: dict[str, Any], escenario: Escenario
) -> None:
    await _pagar(notario, tesoreria, boleta)
    rect = await _rectificar(notario, boleta["ddjj_id"])

    # Aun fuera de término: no hay nada que genere interés.
    response = await _presentar(notario, rect["id"], "2026-11-09")

    assert response.status_code == 201, response.text
    assert [b["escribano"]["id"] for b in response.json()] == [str(escenario.adscripto.id)]


async def test_rectificativa_que_da_menos_avisa_y_no_se_presenta(
    notario: AsyncClient, tesoreria: AsyncClient, boleta: dict[str, Any], escenario: Escenario
) -> None:
    """El saldo a favor todavía no se registra: no se puede perder sin que nadie lo vea."""
    await _pagar(notario, tesoreria, boleta)
    rect = await _rectificar(notario, boleta["ddjj_id"])
    url = f"/api/v1/ddjj/declaraciones/{rect['id']}"
    await notario.post(
        f"{url}/actos/{rect['actos'][0]['id']}/baja", json={"motivo": "No se otorgó"}
    )

    previa = (await notario.get(f"{url}/liquidacion")).json()
    response = await _presentar(notario, rect["id"])

    suya = _de(previa["boletas"], escenario.titular.id)
    assert suya["total_a_pagar"] == "0.00"
    assert any("de más" in a for a in previa["avisos"])
    assert response.status_code == 409
    assert "saldo a favor" in response.json()["detail"]
    original = await notario.get(f"/api/v1/ddjj/declaraciones/{boleta['ddjj_id']}")
    assert original.json()["estado"] == "PRESENTADA"


async def test_reportes_no_cuentan_dos_veces_lo_pagado(
    notario: AsyncClient,
    tesoreria: AsyncClient,
    boleta: dict[str, Any],
    escenario: Escenario,
    db_session: AsyncSession,
) -> None:
    await _pagar(notario, tesoreria, boleta)
    rect = await _rectificar(
        notario, boleta["ddjj_id"], escritura(escenario.titular, 2, "50000000.00")
    )
    boletas = (await _presentar(notario, rect["id"])).json()

    construir = REPORTES["APORTES_PERIODO"].construir
    fila = (await db_session.execute(construir({}))).mappings().one()

    # Lo declarado es el total nuevo de los dos, no original más rectificativa.
    assert fila["declarado"] == sum(Decimal(b["total_en_termino"]) for b in boletas)
    assert fila["pagado"] == Decimal(boleta["total_a_pagar"])
    assert fila["impago"] == sum(Decimal(b["total_a_pagar"]) for b in boletas)
