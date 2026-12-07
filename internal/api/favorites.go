package api

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"

	"github.com/giraffesyo/timeclock/internal/clock"
)

type favoritesBody struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Favorites []clock.Favorite `json:"favorites" doc:"The caller's favorites, in the order they were pinned."`
	}
}

func registerFavorites(a huma.API, d Deps) {
	huma.Register(a, op(http.MethodGet, "/clock/favorites", "list-clock-favorites", "List the caller's timer favorites", "Clock"),
		func(ctx context.Context, _ *struct{}) (*favoritesBody, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			list, err := d.clock(ctx).Favorites(ctx, actor)
			if err != nil {
				return nil, err
			}
			out := &favoritesBody{CacheControl: "no-store"}
			out.Body.Favorites = orEmpty(list)
			return out, nil
		})

	huma.Register(a, op(http.MethodPost, "/clock/favorites", "pin-clock-favorite", "Pin a note and project for the caller", "Clock"),
		func(ctx context.Context, in *struct{ Body clock.FavoriteInput }) (*struct{ Body clock.Favorite }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			out, err := d.clock(ctx).PinFavorite(ctx, actor, in.Body)
			if err != nil {
				return nil, err
			}
			return &struct{ Body clock.Favorite }{out}, nil
		})

	type favoritePath struct {
		ID uuid.UUID `path:"id"`
	}
	huma.Register(a, op(http.MethodDelete, "/clock/favorites/{id}", "unpin-clock-favorite", "Remove one of the caller's timer favorites", "Clock"),
		func(ctx context.Context, in *favoritePath) (*struct{}, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			return nil, d.clock(ctx).UnpinFavorite(ctx, actor, in.ID)
		})

	huma.Register(a, op(http.MethodPost, "/clock/favorites/{id}/activate", "activate-clock-favorite", "Start the caller's clock on a favorite, stopping any different work", "Clock"),
		func(ctx context.Context, in *favoritePath) (*entryBody, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			out, err := d.clock(ctx).ActivateFavorite(ctx, actor, in.ID)
			if err != nil {
				return nil, err
			}
			return &entryBody{out}, nil
		})
}
