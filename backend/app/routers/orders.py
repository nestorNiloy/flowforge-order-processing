from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user, require_allowed_origin
from app.db.session import get_db
from app.models.user import User, UserRole
from app.schemas.order import OrderCreate, OrderListItemRead, OrderPageRead, OrderRead
from app.services.order_service import (
    InsufficientStockError,
    ProductNotFoundError,
    create_order,
    get_order,
    get_order_processing_result,
    list_orders,
)

router = APIRouter(prefix="/api/v1/orders", tags=["orders"])


@router.post(
    "",
    response_model=OrderRead,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_allowed_origin)],
)
def submit_order(
    payload: OrderCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderRead:
    try:
        order = create_order(db, payload, user_id=current_user.id)
    except ProductNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"message": "Product not found", "product_id": exc.product_id},
        ) from exc
    except InsufficientStockError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": "Insufficient inventory", "product_id": exc.product_id},
        ) from exc
    return OrderRead.model_validate(order)


@router.get("", response_model=OrderPageRead)
def read_orders(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderPageRead:
    owner_id = None if current_user.role == UserRole.ADMIN.value else current_user.id
    rows, total = list_orders(db, limit=limit, offset=offset, user_id=owner_id)
    return OrderPageRead(
        items=[
            OrderListItemRead(
                id=order.id,
                customer_reference=order.customer_reference,
                status=order.status,
                total_amount=order.total_amount,
                created_at=order.created_at,
                processing_status=processing_status,
                processed_at=processed_at,
            )
            for order, processing_status, processed_at in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{order_id}", response_model=OrderRead)
def read_order(
    order_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderRead:
    owner_id = None if current_user.role == UserRole.ADMIN.value else current_user.id
    order = get_order(db, order_id, user_id=owner_id)
    if order is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")

    response = OrderRead.model_validate(order)
    processing_result = get_order_processing_result(db, order_id)
    if processing_result is not None:
        response.processing_status = processing_result.processing_status
        response.processed_at = processing_result.processed_at
    return response
